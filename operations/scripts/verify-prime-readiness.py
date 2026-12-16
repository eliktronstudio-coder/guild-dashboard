"""Check treasury schema and migration conditions without exposing balances."""
import os,json,re,subprocess,urllib.parse,urllib.request,urllib.error,pathlib
ROOT=pathlib.Path(__file__).resolve().parents[2]
SSH=['ssh','-i',os.path.expanduser('~/.ssh/xd_operations'),'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=20','root@200.165.236.194']
remote='app=$(systemctl show xd-guild --property=WorkingDirectory --value); cd "$app"; node'
source="require('@next/env').loadEnvConfig(process.cwd());console.log(JSON.stringify({origin:process.env.APP_ORIGIN,url:process.env.NEXT_PUBLIC_SUPABASE_URL}));"
result=subprocess.run(SSH+[remote],input=source,text=True,capture_output=True,timeout=45,check=True)
target=json.loads(result.stdout);assert target['origin']=='https://xd-guild.ru'
url=urllib.parse.urlsplit(target['url']);ref=url.hostname.removesuffix('.supabase.co')
assert url.scheme=='https' and url.hostname.endswith('.supabase.co') and re.fullmatch('[a-z0-9]{20}',ref)
def query(sql):
 req=urllib.request.Request('https://api.supabase.com/v1/projects/'+ref+'/database/query',data=json.dumps({'query':sql}).encode(),headers={'Authorization':'Bearer '+os.environ['SUPABASE_ACCESS_TOKEN'],'Content-Type':'application/json'},method='POST')
 try:
  with urllib.request.urlopen(req,timeout=90) as response:return json.load(response)
 except urllib.error.HTTPError as e:
  print('SUPABASE_SQL_HTTP_ERROR',e.code,flush=True);raise SystemExit(1)

checks = query("""begin read only;
select
  exists(select 1 from public.treasury_expenses where guild_id=g.id and voided_at is null) as prior_expenses,
  exists(select 1 from public.salary_statements where guild_id=g.id and status='locked') as locked_statement,
  exists(select 1 from public.treasury_sales s where s.guild_id=g.id and source='prime' and voided_at is null and guild_units>0 and not private.live_salary_sale(s.id)) as historical_reserves,
  private.fund_balance(g.id,'guild')>=0 as solvent,
  to_regprocedure('public.sell_treasury_loot_before_salary_history(uuid,uuid,integer,integer,bigint,text)') is not null as sale_api
from public.guilds g where slug='xd';
rollback;""")
assert len(checks)==1 and all(type(v) is bool for v in checks[0].values())
print('PRIME_READINESS', json.dumps(checks[0]))
