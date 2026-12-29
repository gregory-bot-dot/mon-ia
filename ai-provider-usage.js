// Only aggregate real attempts. No prompts, keys, individual user IDs or estimates.
export function reportedTokens(data, nativeGemini = false) {
  const count = nativeGemini ? data?.usageMetadata?.totalTokenCount : data?.usage?.total_tokens;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

export async function recordDailyUsage(db,{providerId,quotaScope,modelId,success,status,streamStarted=false,tokens=null},now=Date.now()) {
  const sample = Number.isSafeInteger(tokens) && tokens >= 0;
  await db.prepare(`INSERT INTO ai_provider_usage_daily
    (provider_id,quota_scope,day_utc,model_id,attempts,successes,rate_limits,stream_starts,usage_samples,reported_tokens)
    VALUES (?,?,?,?,1,?,?,?,?,?)
    ON CONFLICT(provider_id,quota_scope,day_utc,model_id) DO UPDATE SET
      attempts=ai_provider_usage_daily.attempts+1,
      successes=ai_provider_usage_daily.successes+excluded.successes,
      rate_limits=ai_provider_usage_daily.rate_limits+excluded.rate_limits,
      stream_starts=ai_provider_usage_daily.stream_starts+excluded.stream_starts,
      usage_samples=ai_provider_usage_daily.usage_samples+excluded.usage_samples,
      reported_tokens=ai_provider_usage_daily.reported_tokens+excluded.reported_tokens`)
    .bind(providerId,quotaScope,new Date(now).toISOString().slice(0,10),modelId,
      success ? 1 : 0,Number(status)===429 ? 1 : 0,streamStarted ? 1 : 0,sample ? 1 : 0,sample ? tokens : 0).run();
}
