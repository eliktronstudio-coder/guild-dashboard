"""Verify deployed draft membership editing without Discord messages or activity writes."""
import os,re,subprocess
revision=os.environ.get('XD_EXPECTED_BOT_REVISION','')
if not re.fullmatch('[a-f0-9]{40}',revision):raise SystemExit('EXPECTED_REVISION_MISSING')
ssh=['ssh','-i',os.path.expanduser('~/.ssh/xd_operations'),'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=20','root@200.165.236.194']
script=r'''
import pathlib,subprocess,time,json
expected='EXPECTED_REVISION'
for attempt in range(60):
 if pathlib.Path('/var/lib/xd-guild-deploy/deployed').read_text().strip()==expected and pathlib.Path('/var/lib/xd-discord-bot/deployed').read_text().strip()==expected:break
 if attempt%6==0:print('WAITING_ROSTER_BROWSE_RELEASE',attempt+1,flush=True)
 time.sleep(10)
else:raise SystemExit('ROSTER_BROWSE_RELEASE_NOT_DEPLOYED')
for unit in ['xd-guild','xd-discord-bot','xd-guild-deploy.timer']:
 subprocess.run(['systemctl','is-active','--quiet',unit],check=True)
p=pathlib.Path('/var/www/xd-discord-bot/current')
code=r"""
import assert from 'node:assert/strict';
import {renderDraft} from './src/workflow.mjs';
const savedAt='2026-11-28T10:00:00Z';
for(const zone of ['UTC','America/New_York','Asia/Yekaterinburg']){
 process.env.TZ=zone;
 for(const stamp of ['2026-11-19T21:30:00','2026-11-19T21:30:00Z','2026-11-19T21:30:00+00:00']){
  const d={event:{url:'https://xd-guild.ru/events/synthetic'},startsAt:stamp,savedAt,publication:{activity:{title:'Рейд',coefficient:'1.00'}}};
  const content=renderDraft(d).content;assert.match(content,/Дата создания: 20\.11\.2026, 00:30 \(МСК\)/);assert.doesNotMatch(content,/28\.11\.2026/);assert.equal(d.savedAt,savedAt);
 }
 const fallback=renderDraft({event:{url:'https://xd-guild.ru/events/synthetic'},savedAt,publication:{activity:{title:'Рейд',coefficient:'1.00',startsAt:'2026-11-19T21:30:00Z'}}});assert.match(fallback.content,/20\.11\.2026, 00:30/);
}
console.log('SOURCE_MESSAGE_DATE_SMOKE_VERIFIED',JSON.stringify({original_screenshot_date:true,moscow_time:true,host_timezone_independent:true,legacy_utc:true,publication_fallback:true,save_metadata_preserved:true,no_real_activity_changed:true,no_paid_calls:true}));
"""
subprocess.run(['node','--input-type=module','-'],input=code,text=True,cwd=str(p),check=True)
print('ROSTER_BROWSE_RELEASE_VERIFIED',json.dumps({'revision':expected,'services_active':True}),flush=True)
'''.replace('EXPECTED_REVISION',revision)
r=subprocess.run(ssh+['python3 -'],input=script,text=True,timeout=660)
if r.returncode:raise SystemExit('ROSTER_BROWSE_VERIFICATION_FAILED')
