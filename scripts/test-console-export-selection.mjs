import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const view = readFileSync(new URL('../components/producer-view.tsx', import.meta.url), 'utf8');
const selector = view.slice(view.indexOf('function clipsForLayer('), view.indexOf('/** DAW-style: place'))
  .replace('(l: ProducerLayer): ProducerClip[]', '(l)');
const clipsForLayer = new Function(`${selector}; return clipsForLayer;`)();
let body = view.slice(view.indexOf('  async function exportSessionBounce()'), view.indexOf('  // Returning from checkout'));
body = body.replace(/const bounceLayers: \{[\s\S]*?\}\[\] = \[\];/, 'const bounceLayers = [];')
  .replaceAll(' as unknown as Record<string, number>', '');
const names = ['clipsForLayer','exportBusy','projectId','songUnlocked','setExportBusy','setEditMsg','layersRef','fxByIdRef','mutedRef','soloIdRef','beatUrl','DEFAULT_TRACK_FX','totalMs','durationMs','automationDocRef','bounceSessionToWavDetailed','titleDraft','projectTitle','downloadBlob'];
const run = new Function(...names, `${body}; return exportSessionBounce();`);
const base = { id:'lane',label:'Vocal',role:'lead',startMs:1000,endMs:3000,audioUrl:null,recordingId:null };
async function exported(layers) {
  let rendered = [];
  const messages = [];
  await run(clipsForLayer,false,null,true,()=>{},m=>messages.push(m),{current:layers},{current:{}},{current:{}},{current:null},null,{},5000,5000,{current:{}}, async opts=>{ rendered = opts.layers; return {blob:new Blob(['wav']),included:rendered.map(l=>l.id),notes:[]}; },'session','session',()=>{});
  assert.ok(!messages.some(m=>/not defined|failed/i.test(m)), messages.join('; '));
  return rendered;
}
// Deleted recording leaves an empty retake lane; never synthesize a task audio request.
assert.deepEqual(await exported([base]), []);
// A surviving region wins even when the parent still names a deleted Booth take.
const current = {...base,audioUrl:'deleted-booth.wav',recordingId:'deleted',clips:[{id:'kept',recordingId:'current',audioUrl:'current.wav',startMs:2000,endMs:2750,offsetMs:400}]};
let out = await exported([base,current]);
assert.equal(out.length,1);
assert.equal(out[0].audioUrl,'/api/recordings/current/audio');
assert.equal(out[0].fallbackUrl,'current.wav');
assert.equal(out[0].offsetMs,400);
assert.equal(out[0].endMs,2750);
// An unresolved current clip must fail strictly, not fall back to the parent's deleted recording.
out = await exported([{...current,clips:[{id:'pending',startMs:0,endMs:1000}]}]);
assert.equal(out[0].audioUrl,'');
assert.equal(out[0].fallbackUrl,null);
// Single-region crop uses the same playback selector.
out = await exported([{...base,recordingId:'single',mediaOffsetMs:600}]);
assert.equal(out[0].offsetMs,600);
assert.equal(out[0].audioUrl,'/api/recordings/single/audio');
console.log('test-console-export-selection: ok');
const bounce = readFileSync(new URL('../lib/client/session-bounce.ts', import.meta.url), 'utf8');
const timing = bounce.slice(bounce.indexOf('    const startMs = Math.max'),bounce.indexOf('    const autoTrackId ='));
const schedule = new Function('layer','buffer','durationMs','baseFx','tailPadMs', `${timing}; return [startSec,offsetSec,playSec];`);
assert.deepEqual(schedule({startMs:2000,endMs:2750,offsetMs:400},{duration:10},20000,{},()=>0),[2,0.4,0.75]);
assert.deepEqual(schedule({startMs:0,endMs:2000,offsetMs:9500},{duration:10},20000,{},()=>0),[0,9.5,0.5]);
assert.deepEqual(schedule({startMs:0},{duration:10},20000,{},()=>0),[0,0,10]);
assert.ok(bounce.includes('src.start(startSec, offsetSec, playSec);'));
console.log('test-console-export-region-timing: ok');
