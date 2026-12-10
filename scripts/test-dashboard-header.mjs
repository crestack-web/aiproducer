import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('components/app-shell.tsx','utf8');
const resolve=source.slice(source.indexOf('function resolveActive('),source.indexOf('export function AppShell(')).replace(/: string \| null/g,'').replace(/: string/g,'').replace(/\?: AppNavKey/g,'').replace(/: AppNavKey/g,'');
const start=source.indexOf('  const projectPathMatch =');
const end=source.indexOf('\n  const go =',start);
const block=source.slice(start,end);
function header(pathname,active,search,pending=null){const context={pathname,active,search,URLSearchParams,window:{location:{search}},pending};return vm.runInNewContext(`${resolve}\nconst current=resolveActive(pathname, search, active);const visual=pending||current;${block}\n({isHomeShell,mobileHeaderTitle});`,context);}
// Selected content must win over a stale URL during instant tab switches.
assert.equal(header('/app','home','?tab=library').isHomeShell,true,'Home must keep its own header with stale Library URL');
assert.equal(header('/app','library','').isHomeShell,false,'Library must not show Home branding with stale Home URL');
assert.equal(header('/app','library','?tab=profile').mobileHeaderTitle,'Library');
assert.equal(header('/app','profile','?tab=library').mobileHeaderTitle,'Profile');
assert.equal(header('/app','home','?tab=profile','library').isHomeShell,true,'Optimistic highlight must not rename current content');
assert.equal(header('/app/studio',undefined,'').mobileHeaderTitle,'Studio');
assert.equal(header('/app/studio/song-1',undefined,'').mobileHeaderTitle,'Booth');
assert.equal(header('/app/console/song-1',undefined,'').mobileHeaderTitle,'Console');
assert.equal(header('/app',undefined,'?tab=library').mobileHeaderTitle,'Library');
console.log('PASS: selected Home/Library/Profile, stale URLs, pending navigation, Studio, Booth and Console headers');
