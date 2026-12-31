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

  const targetNum = Number(Number(targetMiles).toFixed(2));
  const historySummary = recentRuns.length > 0
    ? recentRuns.map((r) => `- ${r.date}: ${r.miles} mi, pace: ${r.pace || 'unknown'}, app/title: ${r.runName || 'unknown'}`).join('\n')
    : 'No previous runs logged yet.';

  const prompt = `You are a strict referee verifying a running workout screenshot for a competitive daily fitness challenge.
Today's date is ${readableDate} (${localDateStr}).
Required minimum single-run distance today: ${targetNum.toFixed(2)} miles (EXACTLY ${targetNum.toFixed(2)} miles or MORE passes; ANYTHING LESS than ${targetNum.toFixed(2)} miles FAILS).

Here is this runner's recent verified run history for trend comparison:
${historySummary}

Inspect the screenshot carefully and return ONLY a JSON object with these exact keys:
{
  "activity_type": "run" | "walk" | "other",
  "walk_indicators_found": boolean,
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
1. RUN VS. WALK CHECK ("activity_type" & "walk_indicators_found"):
   - Inspect the workout title, category label, and activity icon (e.g., Strava running icon vs. walking icon, Apple Fitness "Outdoor Run" vs. "Outdoor Walk", Garmin "Running" vs. "Walking", Nike Run Club).
   - Set "activity_type" to "walk" and "walk_indicators_found" to true if the screenshot says "Walk", "Walking", "Outdoor Walk", "Indoor Walk", "Hike", "Hiking", shows a walking person icon, or shows a walking pace slower than 14:30 /mi (9:00 /km) without an explicit "Run" label.
   - Set "activity_type" to "other" for cycling, daily step totals, or weekly/monthly summaries.
   - Set "is_valid_run" to true ONLY when "activity_type" is "run" and "walk_indicators_found" is false.
2. "date_matches_today": true ONLY if the workout date explicitly matches ${readableDate} / ${localDateStr}, says "Today", or shows a same-day relative timestamp (e.g., "10m ago"). If no date is visible, or it shows another day, set false.
3. "looks_authentic": true if the UI, fonts, alignment, and workout metrics look genuine. Set false if numbers look edited/misaligned, or if the distance/time/pace math does not add up (miles * avg_pace_min_per_mile must roughly match duration_minutes within 15% when both are visible). Also set false if avg_pace_min_per_mile is faster than 4.5 min/mi or slower than 15.5 min/mi.
4. "trend_consistent": Compare the pace and workout stats against the runner's recent history above. Set true if there is no history yet OR if the run is reasonably consistent with their recent trend. Set false ONLY for a major red flag (e.g., suddenly running 2+ min/mi faster than normal over a long distance, or recycled stats).
5. "miles": Read the EXACT single-run distance shown on screen to 2 decimal places (convert km * 0.621371 if shown in km). NEVER round a short distance up to help the runner meet the target.
6. "duration_minutes": total workout duration in decimal minutes (0 if not shown).
7. "avg_pace_min_per_mile": average pace in decimal minutes per mile (e.g., 8:30/mi = 8.5; 0 if not shown).
8. "pace_display": formatted pace string like "8:30 /mi" (or "" if not shown).
9. "label": short app + title string (e.g., "Strava — Morning Run").
10. "reason": clear 1-sentence explanation of why it passed or failed (explicitly state if it was rejected for being a walk, wrong date, or under the required distance).`;

  try {
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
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

    // Exact-match safe comparison in hundredths of a mile (>= target passes, < target fails)
    const milesHundredths = Math.round(miles * 100);
    const targetHundredths = Math.round(targetNum * 100);
    const meetsDistance = milesHundredths >= targetHundredths;

    // Server-side guardrails: must be a confirmed run (not a walk) at a running pace
    const isConfirmedRun = parsed.is_valid_run && parsed.activity_type === 'run' && !parsed.walk_indicators_found;
    const pacePlausible = paceNum === 0 || (paceNum >= 4.5 && paceNum <= 15.5);

    const passed = Boolean(
      isConfirmedRun &&
      parsed.date_matches_today &&
      parsed.looks_authentic &&
      parsed.trend_consistent &&
      pacePlausible &&
      meetsDistance
    );

    let reason = parsed.reason || '';
    if (parsed.activity_type === 'walk' || parsed.walk_indicators_found) {
      reason = reason || 'Rejected: this screenshot looks like a walk rather than a run.';
    } else if (!isConfirmedRun) {
      reason = reason || 'Rejected: screenshot must show a single completed running workout.';
    } else if (!parsed.date_matches_today) {
      reason = reason || 'Screenshot must clearly show today\'s date.';
    } else if (!parsed.looks_authentic || !pacePlausible) {
      reason = reason || 'Screenshot failed authenticity or running-pace verification.';
    } else if (!parsed.trend_consistent) {
      reason = reason || 'Run stats look inconsistent with your recent run history.';
    } else if (!meetsDistance) {
      reason = `Verified ${miles.toFixed(2)} mi, which is under today's ${targetNum.toFixed(2)} mi minimum.`;
    }

    return res.status(200).json({
      passed,
      miles: passed ? miles : 0,
      paceDisplay: passed ? (parsed.pace_display || '') : '',
      label: passed ? (parsed.label || 'Verified Run') : '',
      reason,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
