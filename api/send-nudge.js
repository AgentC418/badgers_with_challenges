import webpush from 'web-push';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { subscription, fromName, message } = req.body;
  if (!subscription) return res.status(400).json({ error: 'Target user has not enabled push notifications' });

  try {
    webpush.setVapidDetails(
      'mailto:badgerswithchallenges@example.com',
      process.env.VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY
    );

    const payload = JSON.stringify({
      title: `Badgers with Challenges`,
      body: `${fromName} nudged you: ${message}`,
    });

    await webpush.sendNotification(subscription, payload);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
