export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { refresh_token, local_date_str, target_miles } = req.body;
  if (!refresh_token || !local_date_str) {
    return res.status(400).json({ error: 'Missing Strava token or date' });
  }

  try {
    // 1. Refresh access token
    const tokenRes = await fetch('https://www.strava.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.STRAVA_CLIENT_ID,
        client_secret: process.env.STRAVA_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token,
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok) return res.status(400).json({ error: 'Failed to refresh Strava token' });

    // 2. Fetch recent activities (last 48 hours to safely cover timezone offsets)
    const afterEpoch = Math.floor(Date.now() / 1000) - 48 * 3600;
    const actRes = await fetch(
      `https://www.strava.com/api/v3/athlete/activities?after=${afterEpoch}&per_page=20`,
      { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
    );
    const activities = await actRes.json();
    if (!Array.isArray(activities)) {
      return res.status(400).json({ error: 'Could not load Strava activities' });
    }

    // 3. Filter to single Run activities occurring on local_date_str (YYYY-MM-DD)
    const todaysRuns = activities.filter((a) => {
      const isRun = a.sport_type === 'Run' || a.type === 'Run' || a.sport_type === 'TrailRun';
      const localDate = (a.start_date_local || '').slice(0, 10);
      return isRun && localDate === local_date_str;
    });

    // Find longest single run today
    let bestRun = null;
    for (const run of todaysRuns) {
      if (!bestRun || run.distance > bestRun.distance) bestRun = run;
    }

    const bestMiles = bestRun ? Number((bestRun.distance / 1609.344).toFixed(2)) : 0;
    const passed = bestMiles >= Number(target_miles);

    return res.status(200).json({
      refresh_token: tokenData.refresh_token,
      found: !!bestRun,
      passed,
      miles: bestMiles,
      run_name: bestRun?.name || null,
      strava_activity_id: bestRun?.id || null,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
