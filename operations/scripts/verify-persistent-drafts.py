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
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {draftStore} from './src/store.mjs';
import {ImportWorkflow,renderDraft} from './src/workflow.mjs';
const dir=mkdtempSync(join(tmpdir(),'xd-persistent-draft-check-')),realNow=Date.now;
let now=Date.now(),store=draftStore(dir),work=0;
Date.now=()=>now;
try{
 const original={id:'pending',owner:'creator',context:{server:'synthetic',channel:'synthetic'},step:'choose',analyzed:true,catalog:{activities:[{id:'a',name:'Рейд',weight:100}],members:[],drops:[]},roster:{members:[],guests:[],unresolved:['Ник для проверки']},loot:{items:[],unresolved:[]}};
 store.put(original);store.put({id:'saved',event:{event_id:'synthetic'}});
 now+=4*86400000;store.put({id:'unrelated'});assert.deepEqual(store.get('pending'),original);
 store.close();store=draftStore(dir);assert.deepEqual(store.get('pending'),original);
 const next=renderDraft(original).components.flatMap(r=>r.components).find(c=>c.custom_id==='xd:pending:images');assert.equal(next.disabled,false);
 const flow=new ImportWorkflow({store,site:async()=>{work++;},ocr:async()=>{work++;}});
 function input(id){return{customId:'xd:'+id+':images',user:{id:'participant'},guildId:'synthetic',channelId:'synthetic',message:{reference:{messageId:'123456789012345678'}},deferUpdate:async()=>{},editReply:async()=>{},reply:async p=>{input.last=p},followUp:async p=>{input.last=p}};}
 await flow.handle(input('pending'));assert.match(input.last.content,/три поля/);
 await flow.handle(input('missing'));assert.equal(input.last.components[0].components[0].custom_id,'xdstart:123456789012345678');assert.equal(work,0);
 now+=40*86400000;store.put({id:'later'});assert.deepEqual(store.get('pending'),original);assert.throws(()=>store.get('saved'),/DRAFT_EXPIRED/);
 console.log('PERSISTENT_DRAFT_SMOKE_VERIFIED',JSON.stringify({four_day_drafts_survive:true,restart:true,manual_state_preserved:true,clickable_navigation:true,source_restart:true,no_automatic_inference:true,saved_summary_cleanup:true,no_real_activity_created:true,no_production_drafts_read:true}));
}finally{Date.now=realNow;store.close();rmSync(dir,{recursive:true,force:true});}
"""
subprocess.run(['node','--input-type=module','-'],input=code,text=True,cwd=str(p),check=True)
print('ROSTER_BROWSE_RELEASE_VERIFIED',json.dumps({'revision':expected,'services_active':True}),flush=True)
'''.replace('EXPECTED_REVISION',revision)
r=subprocess.run(ssh+['python3 -'],input=script,text=True,timeout=660)
if r.returncode:raise SystemExit('ROSTER_BROWSE_VERIFICATION_FAILED')
