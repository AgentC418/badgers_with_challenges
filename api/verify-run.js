export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { imageBase64, mimeType, localDateStr, readableDate, targetMiles, recentRuns = [] } = req.body;
  if (!imageBase64 || !localDateStr || !targetMiles) {
    return res.status(400).json({ error: 'Missing screenshot or run target data' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on Vercel' });
  }

  const historySummary = recentRuns.length > 0
    ? recentRuns.map((r) => `- ${r.date}: ${r.miles} mi, pace: ${r.pace || 'unknown'}, app/title: ${r.runName || 'unknown'}`).join('\n')
    : 'No previous runs logged yet.';

  const prompt = `You are a strict referee verifying a running workout screenshot for a competitive daily fitness challenge.
Today's date is ${readableDate} (${localDateStr}).
Required minimum single-run distance today: ${targetMiles} miles.

Here is this runner's recent verified run history for trend comparison:
${historySummary}

Inspect the screenshot carefully and return ONLY a JSON object with these exact keys:
{
  "is_valid_run": boolean,
  "date_matches_today": boolean,
  "looks_authentic": boolean,
  "trend_consistent": boolean,
  "miles": number,
  "duration_minutes": number,
  "avg_pace_min_per_mile": number,
  "pace_display": string,
  "label": string,
  "reason": string
}

Strict Verification Rules:
1. "is_valid_run": true ONLY if the image clearly shows ONE completed running workout (outdoor run, trail run, treadmill run) inside a real fitness app (Strava, Apple Fitness, Nike Run Club, Garmin, Coros, Polar, MapMyRun, etc.). Set false for walks, cycling, daily step counts, or weekly/monthly totals.
2. "date_matches_today": true ONLY if the workout date explicitly matches ${readableDate} / ${localDateStr}, says "Today", or shows a same-day relative timestamp (e.g., "10m ago"). If no date is visible anywhere, or it shows another day, set false.
3. "looks_authentic": true if the UI, fonts, alignment, and workout metrics look genuine (bonus confidence for GPS map, splits, HR, or elevation). Set false if numbers look Photoshopped, misaligned, altered via browser DevTools, or if the distance/time/pace math does not add up (miles * avg_pace_min_per_mile must roughly match duration_minutes within 15% when both are visible). Also set false if avg_pace_min_per_mile is faster than 4.5 min/mi or slower than 18.0 min/mi.
4. "trend_consistent": Compare the pace, app style, and workout stats against the runner's recent history above. Set true if there is no history yet OR if the run is reasonably consistent with their recent trend (normal day-to-day variation, slightly faster/slower, or switching apps occasionally is fine). Set false ONLY if there is a major red flag—such as an implausible jump (e.g., suddenly running 2+ min/mi faster than their normal pace over a long distance) or stats/timestamps that look recycled from a prior logged run.
5. "miles": single-run distance in miles rounded to 2 decimal places (convert km * 0.621371 if in km).
6. "duration_minutes": total workout duration in decimal minutes (0 if not shown).
7. "avg_pace_min_per_mile": average pace in decimal minutes per mile (e.g., 8:30/mi = 8.5; 0 if not shown).
8. "pace_display": formatted pace string like "8:30 /mi" (or "" if not shown).
9. "label": short app + title string (e.g., "Strava — Morning Run").
10. "reason": clear 1-sentence explanation of why it passed or failed.`;

  try {
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: mimeType || 'image/jpeg',
                    data: imageBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        }),
      }
    );

    const data = await geminiRes.json();
    if (!geminiRes.ok) {
      return res.status(500).json({ error: data.error?.message || 'Gemini verification failed' });
    }

    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return res.status(500).json({ error: 'Empty response from AI verifier' });

    const parsed = JSON.parse(rawText);
    const miles = Number(Number(parsed.miles || 0).toFixed(2));
    const paceNum = Number(parsed.avg_pace_min_per_mile || 0);

    // Server-side hard guardrails on top of Gemini's judgment
    const pacePlausible = paceNum === 0 || (paceNum >= 4.5 && paceNum <= 18.0);
    const passed = Boolean(
      parsed.is_valid_run &&
      parsed.date_matches_today &&
      parsed.looks_authentic &&
      parsed.trend_consistent &&
      pacePlausible &&
      miles >= Number(targetMiles)
    );

    let reason = parsed.reason || '';
    if (!parsed.date_matches_today) {
      reason = reason || 'Screenshot must clearly show today\'s date.';
    } else if (!parsed.looks_authentic || !pacePlausible) {
      reason = reason || 'Screenshot failed authenticity or pace verification.';
    } else if (!parsed.trend_consistent) {
      reason = reason || 'Run stats look inconsistent with your recent run history.';
    } else if (parsed.is_valid_run && miles < Number(targetMiles)) {
      reason = `Verified ${miles.toFixed(2)} mi, but today requires at least ${Number(targetMiles).toFixed(2)} mi in a single run.`;
    }

    return res.status(200).json({
      passed,
      miles,
      paceDisplay: parsed.pace_display || '',
      label: parsed.label || 'Verified Run',
      reason,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
