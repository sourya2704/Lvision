# Lvision

A live "video call" with an AI. Open it on your phone, point the camera at anything
(a homework problem, a label, a device, a room), and talk. The AI sees the camera and answers out loud.

Every user types **their own API key** on the start screen. The key is saved only in that
browser (untick "Remember my key" to not save it) and is sent only to the AI provider.

## Modes

| Mode | How it works | Key |
|---|---|---|
| **Gemini Live** (best) | Mic + 1 camera frame/sec stream live to Gemini. Real voice replies, you can interrupt. | Free Gemini key from https://aistudio.google.com/apikey |
| **Any LLM** | Speak a question → current camera frame + question go to a vision model → answer is read aloud. | Gemini, OpenAI, OpenRouter, Groq, or Ollama / your own model (OpenAI-compatible API) |

## Run on your phone (no laptop needed)

The app is a static site (everything is in `public/`). Host it for free:

- **Vercel:** vercel.com → Add New → Project → import this repo → Deploy.
- **Netlify:** app.netlify.com → Add new site → Import from GitHub → pick this repo → Deploy.

You get an `https://…` link. Open it on your phone, enter your key, tap **Start call**.

## Run locally

```bash
npm start
```

Open http://localhost:3000. To try it on your phone from your laptop, run
`npx cloudflared tunnel --url http://localhost:3000` and open the https link it prints.

## Tips

- If Google renames the Live model, change the **Model** field (for example `gemini-3.1-flash-live-preview`).
- Use headphones so the AI doesn't hear itself.
- Voice input in "Any LLM" mode works best in Chrome. You can always type in the text box instead.
