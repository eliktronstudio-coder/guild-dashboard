"""Check treasury schema and migration conditions without exposing balances."""
import os,json,re,subprocess,urllib.parse,urllib.request,urllib.error,pathlib
ROOT=pathlib.Path(__file__).resolve().parents[2]
SSH=['ssh','-i',os.path.expanduser('~/.ssh/xd_operations'),'-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=20','root@200.165.236.194']
remote='app=$(systemctl show xd-guild --property=WorkingDirectory --value); cd "$app"; node'
source = """
require('@next/env').loadEnvConfig(process.cwd());
(async () => {
  const env = process.env;
  if (env.APP_ORIGIN !== 'https://xd-guild.ru') throw Error('origin');
  const headers = { apikey: env.SUPABASE_SECRET_KEY, Prefer: 'count=exact' };
  async function hasRows(query) {
    const response = await fetch(env.NEXT_PUBLIC_SUPABASE_URL + '/rest/v1/' + query, {
      method: 'HEAD', headers, signal: AbortSignal.timeout(15000)
    });
    const range = response.headers.get('content-range');
    if (!response.ok || !range || !/[/][0-9]+$/.test(range)) return null;
    return Number(range.split('/')[1]) > 0;
  }
  const scope = 'guild_id=eq.00000000-0000-4000-8000-000000000001&select=id&limit=1';
  console.log(JSON.stringify({
    projectSqlConnection: Boolean(env.SUPABASE_DB_URL || env.POSTGRES_URL || env.DATABASE_URL),
    hasExpenses: await hasRows('treasury_expenses?voided_at=is.null&' + scope),
    hasArchives: await hasRows('period_archives?' + scope),
    hasAllocations: await hasRows('treasury_allocations?voided_at=is.null&' + scope),
    hasLockedStatement: await hasRows('salary_statements?status=eq.locked&' + scope)
  }));
})().catch(() => process.exit(1));
"""
result = subprocess.run(SSH+[remote],input=source,text=True,capture_output=True,timeout=90,check=True)
status = json.loads(result.stdout)
assert all(value is None or type(value) is bool for value in status.values())
print("PRIME_READINESS",json.dumps(status))
