import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({entryPoints:['src/utils/artistEngine.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const a=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
for(const variant of ['AR Rahman','A.R. Rahman','A. R. Rahman','a r rahman','ＡＲ Ｒａｈｍａｎ']) assert.equal(a.artistIdentity(variant),a.artistIdentity('A. R. Rahman'));
assert.equal(a.artistIdentity('Beyoncé'),a.artistIdentity('Beyonce'));
assert.equal(a.artistIdentity('Beyonce\u0301'),a.artistIdentity('Beyoncé'));
assert.notEqual(a.artistIdentity('माला'),a.artistIdentity('मिला'),'Indic vowel marks remain meaningful');
assert.notEqual(a.artistIdentity('Arijit Singh'),a.artistIdentity('Ajeet Singh'),'No speculative fuzzy merging');
assert.deepEqual(a.splitArtists('Arijit Singh feat. Shreya Ghoshal'),['Arijit Singh','Shreya Ghoshal']);
assert.deepEqual(a.splitArtists('Arijit Singh (featuring Shreya Ghoshal & Sonu Nigam)'),['Arijit Singh','Shreya Ghoshal','Sonu Nigam']);
assert.deepEqual(a.splitArtists('Arijit Singh ft.Shreya Ghoshal'),['Arijit Singh','Shreya Ghoshal']);
assert.deepEqual(a.splitArtists('Arijit Singh/Shreya Ghoshal; Sonu Nigam | Udit Narayan'),['Arijit Singh','Shreya Ghoshal','Sonu Nigam','Udit Narayan']);
assert.deepEqual(a.splitArtists('A.R. Rahman &amp; AR Rahman + A R Rahman'),['A. R. Rahman']);
assert.deepEqual(a.splitArtists('AC/DC & Arijit Singh'),['AC/DC','Arijit Singh']);
assert.deepEqual(a.splitArtists('Earth, Wind & Fire feat. Shreya Ghoshal'),['Earth, Wind & Fire','Shreya Ghoshal']);
assert.deepEqual(a.splitArtists('Vishal & Shekhar, Shreya Ghoshal'),['Vishal-Shekhar','Shreya Ghoshal']);
assert.deepEqual(a.splitArtists('Shankar, Ehsaan & Loy'),['Shankar-Ehsaan-Loy']);
assert.deepEqual(a.splitArtists('Arijit Singh (Singer), Sonu Nigam'),['Arijit Singh','Sonu Nigam']);
assert.deepEqual(a.splitArtists(' , ; '),['Unknown Artist']);
const tracks=[{path:'one',artist:'AR Rahman, A.R. Rahman'},{path:'two',artist:'A R Rahman'},{path:'three',artist:'Sonu Nigam'},{path:'one',artist:'AR Rahman'}];
const groups=a.buildArtistDictionary(tracks);
assert.equal(groups.length,2);assert.equal(groups.find(v=>v.id===a.artistIdentity('AR Rahman')).trackIds.length,2,'Distinct songs only, even duplicate credits/rows');
assert.equal(a.sortArtists(groups,'most')[0].name,'A. R. Rahman');assert.equal(a.sortArtists(groups,'fewest')[0].name,'Sonu Nigam');
assert.equal(a.sortArtists(groups,'az')[0].name,'A. R. Rahman');assert.equal(a.sortArtists(groups,'za')[0].name,'Sonu Nigam');
assert.equal(a.findArtistArtwork({AR_Rahman:'cached.jpg'},'A. R. Rahman'),'cached.jpg','Existing portrait caches survive spelling normalization');
console.log('PASS: initials, accents, Indic names, collaborations, groups, duplicate credits, artwork aliases and all artist sort orders');

let scans = 0;
const portraits = new Proxy({ AR_Rahman: 'portrait.jpg', Sonu_Nigam: 'sonu.jpg' }, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
for (let i = 0; i < 1500; i++) {
  assert.equal(a.findArtistArtwork(portraits, 'A. R. Rahman'), 'portrait.jpg');
  assert.equal(a.findArtistArtwork(portraits, `Missing artist ${i}`), undefined);
}
assert.equal(scans, 1, 'Repeated hits and misses must not rescan the full portrait cache');
assert.equal(a.findArtistArtwork({...portraits, New_Artist:'new.jpg'}, 'New Artist'), 'new.jpg', 'A changed snapshot refreshes the index');
console.log('PASS: thousands of portrait hits/misses perform a single cache scan');
