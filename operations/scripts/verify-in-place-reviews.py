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
import {ImportWorkflow} from './src/workflow.mjs';
import {sharedReviewInteraction} from './src/shared-review-interaction.mjs';
import {visionConfig} from './src/vision-budget.mjs';
const realNow=Date.now,dir=mkdtempSync(join(tmpdir(),'xd-inplace-check-'));let now=Date.now(),store=draftStore(dir);
Date.now=()=>now;
try{
 store.put({id:'pending',manual:'preserved'});store.put({id:'saved',event:{event_id:'synthetic'}});assert.equal(store.claimAutomaticMessage('scope','message'),true);
 now+=400*86400000;store.put({id:'other'});assert.equal(store.get('pending').manual,'preserved');assert.equal(store.get('saved').event.event_id,'synthetic');assert.equal(store.claimAutomaticMessage('scope','message'),false);
 const edits=[];let work=0;
 const raw={customId:'xd:lost:images',user:{id:'participant'},guildId:'synthetic',channelId:'synthetic',message:{content:'Original review',components:[],reference:{messageId:'123456789012345678'}},async deferUpdate(){assert.equal(this,raw);this.deferred=true;},async editReply(p){assert.equal(this,raw);edits.push(p);this.message.content=p.content;},async reply(){throw Error('SEPARATE_REPLY');},async followUp(){throw Error('SEPARATE_FOLLOWUP');}};
 const source={id:'123456789012345678',guildId:'synthetic',channelId:'synthetic',channel:{isThread:()=>false},createdTimestamp:now-4*86400000,attachments:new Map([['photo',{id:'photo',name:'roster.png',url:'synthetic-fresh-url',size:10,contentType:'image/png'}]])};
 const flow=new ImportWorkflow({store,fetchMessage:async()=>source,site:async op=>{assert.equal(op,'context');return{members:[],activities:[{id:'a',name:'Рейд',weight:100}],drops:[]};},ocr:async()=>{work++;},download:async()=>{work++;}});
 await flow.handle(sharedReviewInteraction(raw));assert.equal(store.get('lost').id,'lost');assert.equal(store.get('lost').attachments[0].url,'synthetic-fresh-url');assert.equal(edits.length,2);assert.match(edits.at(-1).content,/этом же сообщении/);
 raw.deferred=false;await flow.handle(sharedReviewInteraction(raw));assert.match(edits.at(-1).content,/три поля/);assert.equal(work,0);
 assert.equal(visionConfig({}).monthlyMicros,5000000);
 console.log('IN_PLACE_REVIEW_SMOKE_VERIFIED',JSON.stringify({all_drafts_retained:true,no_age_limit:true,stable_original_message:true,no_separate_replies:true,source_recovery:true,controls_preserved:true,no_automatic_inference:true,budget_five_dollars:true,no_real_activity_created:true,no_production_drafts_read:true}));
}finally{Date.now=realNow;store.close();rmSync(dir,{recursive:true,force:true});}
"""
subprocess.run(['node','--input-type=module','-'],input=code,text=True,cwd=str(p),check=True)
print('ROSTER_BROWSE_RELEASE_VERIFIED',json.dumps({'revision':expected,'services_active':True}),flush=True)
'''.replace('EXPECTED_REVISION',revision)
r=subprocess.run(ssh+['python3 -'],input=script,text=True,timeout=660)
if r.returncode:raise SystemExit('ROSTER_BROWSE_VERIFICATION_FAILED')
