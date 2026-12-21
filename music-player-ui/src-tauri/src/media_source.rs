use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};
use symphonia::core::{
    formats::FormatOptions,
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::{Hint, ProbeResult},
};

pub fn audio_track(
    format: &dyn symphonia::core::formats::FormatReader,
) -> Option<&symphonia::core::formats::Track> {
    format.tracks().iter().find(|track| {
        symphonia::default::get_codecs()
            .get_codec(track.codec_params.codec)
            .is_some()
    })
}

struct OffsetFile {
    file: File,
    offset: u64,
    length: u64,
}
impl Read for OffsetFile {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buffer)
    }
}
impl Seek for OffsetFile {
    fn seek(&mut self, position: SeekFrom) -> std::io::Result<u64> {
        let position = match position {
            SeekFrom::Start(value) => self.offset.checked_add(value),
            SeekFrom::End(value) => self
                .offset
                .checked_add(self.length)
                .and_then(|v| v.checked_add_signed(value)),
            SeekFrom::Current(value) => self.file.stream_position()?.checked_add_signed(value),
        }
        .filter(|value| *value >= self.offset)
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid media seek")
        })?;
        self.file
            .seek(SeekFrom::Start(position))
            .map(|value| value - self.offset)
    }
}
impl MediaSource for OffsetFile {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.length)
    }
}

// Some encoders write a Xing header with zero frames. Symphonia subtracts
// encoder delay from that unsigned zero. Hide only the invalid marker in the
// virtual input so the demuxer uses bitrate estimation; leave the file intact.
struct RepairedMp3 {
    file: File,
    marker: u64,
}
impl Read for RepairedMp3 {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let start = self.file.stream_position()?;
        let count = self.file.read(buffer)?;
        for (i, byte) in buffer[..count].iter_mut().enumerate() {
            let offset = start + i as u64;
            if offset >= self.marker && offset < self.marker + 4 {
                *byte = b"Junk"[(offset - self.marker) as usize];
            }
        }
        Ok(count)
    }
}
impl Seek for RepairedMp3 {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.file.seek(pos)
    }
}
impl MediaSource for RepairedMp3 {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        self.file.metadata().ok().map(|m| m.len())
    }
}
fn invalid_xing(file: &mut File) -> Option<u64> {
    let mut header = [0u8; 10];
    file.seek(SeekFrom::Start(0)).ok()?;
    file.read_exact(&mut header).ok()?;
    let offset = if &header[..3] == b"ID3" {
        if header[6..10].iter().any(|b| b & 0x80 != 0) {
            return None;
        }
        let size = header[6..10].iter().fold(0u64, |n, b| (n << 7) | *b as u64);
        if size > 64 * 1024 * 1024 {
            return None;
        }
        10 + size
            + if header[3] == 4 && header[5] & 0x10 != 0 {
                10
            } else {
                0
            }
    } else {
        0
    };
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut frame = [0u8; 64];
    file.read_exact(&mut frame).ok()?;
    if frame[0] != 0xff || frame[1] & 0xe6 != 0xe2 {
        return None;
    }
    let mono = frame[3] >> 6 == 3;
    let side = if frame[1] & 0x18 == 0x18 {
        if mono {
            17
        } else {
            32
        }
    } else if mono {
        9
    } else {
        17
    };
    let marker = 4 + side;
    if (&frame[marker..marker + 4] == b"Xing" || &frame[marker..marker + 4] == b"Info")
        && u32::from_be_bytes(frame[marker + 4..marker + 8].try_into().ok()?) & 1 != 0
        && frame[marker + 8..marker + 12] == [0, 0, 0, 0]
    {
        Some(offset + marker as u64)
    } else {
        None
    }
}

pub fn probe(
    mut file: File,
    hint: &Hint,
    options: &FormatOptions,
) -> Result<(ProbeResult, bool), String> {
    let damaged = invalid_xing(&mut file);
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    if let Some(marker) = damaged {
        return symphonia::default::get_probe()
            .format(
                hint,
                MediaSourceStream::new(Box::new(RepairedMp3 { file, marker }), Default::default()),
                options,
                &MetadataOptions::default(),
            )
            .map(|result| (result, true))
            .map_err(|e| e.to_string());
    }
    let mut backup = file.try_clone().map_err(|e| e.to_string())?;
    match symphonia::default::get_probe().format(
        hint,
        MediaSourceStream::new(Box::new(file), Default::default()),
        options,
        &MetadataOptions::default(),
    ) {
        Ok(result) => Ok((result, false)),
        Err(error) => {
            let original = error.to_string();
            if !original.contains("id3v2:") {
                return Err(original);
            }
            backup.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
            let mut header = [0u8; 10];
            backup
                .read_exact(&mut header)
                .map_err(|_| original.clone())?;
            if &header[..3] != b"ID3"
                || ![2, 3, 4].contains(&header[3])
                || header[6..10].iter().any(|v| v & 0x80 != 0)
            {
                return Err(original);
            }
            let size = header[6..10]
                .iter()
                .fold(0u64, |size, byte| (size << 7) | *byte as u64);
            let offset = 10
                + size
                + if header[3] == 4 && header[5] & 0x10 != 0 {
                    10
                } else {
                    0
                };
            let length = backup.metadata().map_err(|e| e.to_string())?.len();
            if size > 64 * 1024 * 1024 || offset >= length {
                return Err(original);
            }
            backup
                .seek(SeekFrom::Start(offset))
                .map_err(|e| e.to_string())?;
            // Discard only the bounded damaged tag, never audio frames or arbitrary file bytes.
            let source = OffsetFile {
                file: backup,
                offset,
                length: length - offset,
            };
            symphonia::default::get_probe()
                .format(
                    hint,
                    MediaSourceStream::new(Box::new(source), Default::default()),
                    options,
                    &MetadataOptions::default(),
                )
                .map(|result| (result, true))
                .map_err(|e| format!("{original}; audio recovery failed: {e}"))
        }
    }
}
