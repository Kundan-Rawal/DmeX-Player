//! Queue transport lives outside the WebView so screen-off playback can advance.
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::Emitter;
#[derive(Default)]
pub struct QueueState {
    value: Value,
    pub armed: bool,
    revision: u64,
}
pub static QUEUE: Mutex<QueueState> = Mutex::new(QueueState {
    value: Value::Null,
    armed: false,
    revision: 0,
});
fn snapshot(state: &QueueState) -> Value {
    let mut queue = state.value.clone();
    if !queue.is_null() {
        let mut metrics = [0.0f32; 10];
        let mut level = 0.0f32;
        unsafe {
            super::get_audio_metrics(metrics.as_mut_ptr(), &mut level);
        }
        queue["position"] = json!(metrics[0]);
    }
    json!({"queue":queue,"revision":state.revision,"playing":unsafe {super::audio_transport_flags()} & 2 != 0})
}
fn persist(key: &str, value: &Value) -> Result<(), String> {
    use tauri::Manager;
    let Some(app) = super::APP_HANDLE.get() else {
        return Ok(());
    };
    let Some(app_state) = app.try_state::<super::AppState>() else {
        return Ok(());
    };
    let conn = app_state.db_conn.lock().map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", rusqlite::params![key,value.to_string()]).map_err(|e|e.to_string())?;
    Ok(())
}
fn save_position() -> Result<(), String> {
    let position = {
        let queue = QUEUE.lock().map_err(|e| e.to_string())?;
        if queue.value["currentId"].is_null() {
            return Ok(());
        }
        let mut metrics = [0.0f32; 10];
        let mut level = 0.0f32;
        unsafe {
            super::get_audio_metrics(metrics.as_mut_ptr(), &mut level);
        }
        json!({"currentId":queue.value["currentId"],"position":metrics[0]})
    };
    persist("dmex_mobile_position_v1", &position)
}
#[tauri::command]
pub fn mobile_queue_sync(
    queue: Value,
    expected: Option<String>,
    force: bool,
) -> Result<Value, String> {
    let mut state = QUEUE.lock().map_err(|e| e.to_string())?;
    if queue["entries"]
        .as_array()
        .map_or(true, |v| v.len() > 20000)
    {
        return Err("Invalid queue".into());
    }
    if force || state.value.is_null() || state.value["currentId"].as_str() == expected.as_deref() {
        if state.value["currentId"] != queue["currentId"] {
            state.armed = false;
        }
        state.value = queue;
        state.revision += 1;
    }
    let result = snapshot(&state);
    let saved = state.value.clone();
    drop(state);
    persist("dmex_mobile_queue_v1", &saved)?;
    Ok(result)
}
#[tauri::command]
pub fn mobile_queue_snapshot(after: Option<u64>) -> Result<Option<Value>, String> {
    let state = QUEUE.lock().map_err(|e| e.to_string())?;
    if after.is_some_and(|revision| revision >= state.revision) {
        Ok(None)
    } else {
        Ok(Some(snapshot(&state)))
    }
}
fn target(value: &Value, direction: i32, automatic: bool) -> Option<usize> {
    let entries = value["entries"].as_array()?;
    let index = entries.iter().position(|e| e["id"] == value["currentId"])?;
    if automatic && value["repeat"] == "ONE" {
        return Some(index);
    }
    if direction < 0 {
        if let Some(history) = value["history"].as_array() {
            for id in history.iter().rev() {
                if let Some(previous) = entries.iter().position(|e| &e["id"] == id) {
                    return Some(previous);
                }
            }
        }
        return index.checked_sub(1).or_else(|| {
            if value["repeat"] == "ALL" {
                entries.len().checked_sub(1)
            } else {
                Some(index)
            }
        });
    }
    if index + 1 < entries.len() {
        Some(index + 1)
    } else if value["repeat"] == "ALL" && !entries.is_empty() {
        Some(0)
    } else {
        None
    }
}
pub fn advance(direction: i32, automatic: bool) -> Result<(), String> {
    let mut state = QUEUE.lock().map_err(|e| e.to_string())?;
    if automatic && (!state.armed || !unsafe { super::audio_track_finished() }) {
        return Ok(());
    }
    if direction < 0 {
        let mut metrics = [0.0f32; 10];
        let mut level = 0.0f32;
        unsafe {
            super::get_audio_metrics(metrics.as_mut_ptr(), &mut level);
        }
        if metrics[0] > 3.0 {
            super::execute_resolved_audio_command(&mut "SEEK 0".into())?;
            super::execute_resolved_audio_command(&mut "PLAY".into())?;
            state.armed = true;
            return Ok(());
        }
    }
    let Some(index) = target(&state.value, direction, automatic) else {
        if automatic {
            state.armed = false;
            let _ = super::execute_resolved_audio_command(&mut "PAUSE".to_string());
            if let Some(app) = super::APP_HANDLE.get() {
                let _ = app.emit(
                    "mobile-transport",
                    json!({"action":6,"playing":false,"position":0,"ok":true}),
                );
            }
        }
        return Ok(());
    };
    state.armed = false;
    let entry = state.value["entries"][index].clone();
    let path = entry["track"]["path"]
        .as_str()
        .ok_or("Missing queue source")?;
    // Local sources (including content URIs) use the same decoder as foreground loads.
    let source = if entry["track"]["source"] == "cloud" {
        let id = entry["track"]["sourceId"]
            .as_str()
            .ok_or("Cloud source ID missing")?;
        let response = super::fetch_cloud_api(format!("https://saavn.dev/api/songs?ids={id}"))?;
        let data: Value = serde_json::from_str(&response).map_err(|e| e.to_string())?;
        let url = data["data"][0]["downloadUrl"]
            .as_array()
            .and_then(|v| v.last())
            .and_then(|v| v["url"].as_str())
            .ok_or("Online track unavailable")?;
        super::download_cloud_stream(
            url.into(),
            super::APP_HANDLE.get().ok_or("App unavailable")?.clone(),
        )?
    } else {
        path.to_owned()
    };
    let mut load = format!("LOAD {source}");
    if let Err(error) = super::execute_resolved_audio_command(&mut load) {
        if let Some(app) = super::APP_HANDLE.get() {
            let _ = app.emit("mobile-queue-error", &error);
        }
        return Err(error);
    }
    super::execute_resolved_audio_command(&mut "PLAY".to_string())?;
    let old = state.value["currentId"].clone();
    let repeat_one = automatic && state.value["repeat"] == "ONE";
    if let Some(history) = state.value["history"].as_array_mut() {
        if direction < 0 {
            while let Some(previous) = history.pop() {
                if previous == entry["id"] {
                    break;
                }
            }
        } else if !repeat_one {
            history.push(old);
        }
        if history.len() > 500 {
            history.remove(0);
        }
    }
    state.value["currentId"] = entry["id"].clone();
    state.value["position"] = json!(0);
    state.armed = true;
    state.revision += 1;
    persist("dmex_mobile_queue_v1", &state.value)?;
    #[cfg(target_os = "android")]
    if let Some(app) = super::APP_HANDLE.get() {
        use tauri::Manager;
        let media = app.state::<super::android_media::Media<tauri::Wry>>();
        let _=media.0.run_mobile_plugin::<Value>("update",json!({"state":{
            "hasTrack":true,"playing":true,"position":0,
            "title":entry["track"]["name"],"artist":entry["track"]["artist"],
            "duration":entry["track"]["duration"].as_f64().unwrap_or(0.0)*1000.0,
            "canNext":target(&state.value,1,false).is_some(),"canPrevious":target(&state.value,-1,false).is_some()
        }}));
    }
    if let Some(app) = super::APP_HANDLE.get() {
        let _ = app.emit("mobile-queue-changed", snapshot(&state));
    }
    Ok(())
}
pub fn start() {
    std::thread::Builder::new()
        .name("dmex-queue".into())
        .spawn(|| {
            let mut last_position = std::time::Instant::now();
            loop {
                std::thread::sleep(std::time::Duration::from_millis(200));
                if last_position.elapsed() >= std::time::Duration::from_secs(5) {
                    if let Err(error) = save_position() {
                        if let Some(app) = super::APP_HANDLE.get() {
                            let _ = app.emit("mobile-queue-error", error);
                        }
                    }
                    last_position = std::time::Instant::now();
                }
                if let Err(error) = advance(1, true) {
                    if let Some(app) = super::APP_HANDLE.get() {
                        let _ = app.emit("mobile-queue-error", error);
                    }
                }
            }
        })
        .expect("Queue worker");
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeat_and_end() {
        let mut q = json!({"entries":[{"id":"a"},{"id":"b"}],"currentId":"b","repeat":"OFF"});
        assert_eq!(target(&q, 1, true), None);
        assert_eq!(target(&q, -1, false), Some(0));
        q["repeat"] = json!("ALL");
        assert_eq!(target(&q, 1, true), Some(0));
        q["repeat"] = json!("ONE");
        assert_eq!(target(&q, 1, true), Some(1));
    }
}
