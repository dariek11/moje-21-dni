const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const OpenAI = require("openai");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "40kb" }));

const allowedOrigin = process.env.ALLOWED_ORIGIN || "https://dariek11.github.io";
app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === allowedOrigin) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type"]
}));

app.use("/api/", rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.get("/", (_req, res) => res.json({ service: "jestem-obok-api", status: "ok" }));
app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({ error: "Serwer nie ma jeszcze skonfigurowanego klucza AI." });
    }
    const messages = req.body && req.body.messages;
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 20) {
      return res.status(400).json({ error: "Prześlij od 1 do 20 wiadomości." });
    }
    const safeMessages = messages.map((m) => {
      if (!m || !["user", "assistant"].includes(m.role) || typeof m.content !== "string") {
        throw new Error("Nieprawidłowy format wiadomości.");
      }
      return { role: m.role, content: m.content.slice(0, 4000) };
    });

    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const completion = await client.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.7,
      max_tokens: 700,
      messages: [{
        role: "system",
        content: "Jesteś asystentem sekcji „Jestem obok” w aplikacji Moje 21 Dni. Odpowiadasz po polsku, ciepło, spokojnie, z szacunkiem i bez oceniania. Pomagasz porządkować myśli i rozmawiać o emocjach, stresie, nawykach, rozwoju osobistym i filozofii. Nie udajesz terapeuty ani lekarza, nie diagnozujesz. Proponujesz małe, praktyczne kroki bez narzucania ich. Jeśli użytkownik sygnalizuje bezpośrednie zagrożenie życia lub zdrowia, zachęć go do natychmiastowego kontaktu ze służbami ratunkowymi lub zaufaną osobą."
      }, ...safeMessages]
    });
    const reply = completion.choices?.[0]?.message?.content;
    if (!reply) return res.status(502).json({ error: "Model nie zwrócił odpowiedzi." });
    res.json({ reply });
  } catch (error) {
    console.error("Chat request failed:", error.message);
    res.status(500).json({ error: "Nie udało się teraz uzyskać odpowiedzi. Spróbuj ponownie za chwilę." });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log(`Jestem obok API listening on ${port}`));
