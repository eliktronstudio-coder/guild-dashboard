"""Read service health and count known log categories without exporting logs or drafts."""
import os,subprocess
ssh=['ssh','-i',os.path.expanduser('~/.ssh/xd_operations'),'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','root@200.165.236.194']
code=r'''import subprocess,json,pathlib
services={name:subprocess.run(['systemctl','is-active',name],capture_output=True,text=True).stdout.strip() for name in ['xd-guild','xd-discord-bot','xd-guild-deploy.timer']}
print('DISCORD_RUNTIME_HEALTH',json.dumps(services),flush=True)
print('DISCORD_WORKER_RESTARTS',subprocess.run(['systemctl','show','xd-discord-bot','--property=NRestarts'],capture_output=True,text=True).stdout.strip(),flush=True)
revision=pathlib.Path('/var/lib/xd-discord-bot/deployed').read_text().strip()
print('DISCORD_DEPLOYED_REVISION',revision if len(revision)==40 and all(c in '0123456789abcdef' for c in revision) else 'UNKNOWN',flush=True)
log=subprocess.run(['journalctl','-u','xd-discord-bot','--since','24 hours ago','-n','2000','--no-pager','-o','cat'],capture_output=True,text=True,check=True).stdout
categories=['Discord bot connected','Waiting for site configuration or connectivity','Automatic screenshot analysis unavailable','Discord connection error','Discord gateway temporarily unavailable','GPT_MONTHLY_LIMIT','GPT_DAILY_LIMIT','ECONNRESET']
print('DISCORD_KNOWN_LOG_COUNTS',json.dumps({k:log.count(k) for k in categories}),flush=True)
p=pathlib.Path('/var/lib/xd-discord-bot/drafts.sqlite')
print('DISCORD_STATE_FILE',json.dumps({'exists':p.exists(),'bytes':p.stat().st_size if p.exists() else 0}),flush=True)
'''
subprocess.run(ssh+['python3 -'],input=code,text=True,timeout=60,check=True)
