export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { imageBase64, mimeType, localDateStr, readableDate, targetMiles } = req.body;
  if (!imageBase64 || !localDateStr || !targetMiles) {
    return res.status(400).json({ error: 'Missing screenshot or run target data' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on Vercel' });
  }

  const prompt = `You are verifying a running workout screenshot for a daily fitness challenge.
Today's date is ${readableDate} (${localDateStr}).
The required minimum single-run distance today is ${targetMiles} miles.

Inspect the image and return ONLY a JSON object with these exact keys:
{
  "is_valid_run": boolean,
  "date_matches_today": boolean,
  "miles": number,
  "label": string,
  "reason": string
}

Rules:
- "is_valid_run": true ONLY if the screenshot clearly shows a completed single running workout (outdoor run, treadmill run, trail run) from a fitness/running app (e.g., Strava, Apple Fitness, Nike Run Club, Garmin, Coros, MapMyRun, Polar, etc.). Set false for walks, cycling, daily step totals, or non-workout images.
- "date_matches_today": true if the workout date shown matches ${readableDate} / ${localDateStr}, says "Today", or shows a relative time from today (e.g. "15m ago"). Set false if it clearly shows an older date. If no date is visible anywhere on the screenshot, set false and explain in "reason".
- "miles": the single-run distance in miles rounded to 2 decimal places. If the screenshot displays kilometers (km), convert to miles (km * 0.621371). Set 0 if unreadable.
- "label": short string with the app or run title (e.g., "Strava — Morning Run" or "Apple Fitness Run").
- "reason": short, friendly 1-sentence explanation (especially if rejected, e.g., "Screenshot shows yesterday's date" or "Distance is 1.50 mi, below today's 2.14 mi target").`;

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
    if (!rawText) {
      return res.status(500).json({ error: 'Empty response from AI verifier' });
    }

    const parsed = JSON.parse(rawText);
    const miles = Number(Number(parsed.miles || 0).toFixed(2));
    const passed = Boolean(parsed.is_valid_run && parsed.date_matches_today && miles >= Number(targetMiles));

    let reason = parsed.reason || '';
    if (parsed.is_valid_run && parsed.date_matches_today && miles < Number(targetMiles)) {
      reason = `Verified ${miles.toFixed(2)} mi, but today requires at least ${Number(targetMiles).toFixed(2)} mi in a single run.`;
    }

    return res.status(200).json({
      passed,
      miles,
      label: parsed.label || 'Verified Run',
      reason,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
