const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const OpenAI = require("openai");
const crypto = require("node:crypto");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "40kb" }));

const allowedOrigin = process.env.ALLOWED_ORIGIN || "https://dariek11.github.io";
app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === allowedOrigin) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version", "MCP-Session-Id", "Accept", "Last-Event-ID"],
  exposedHeaders: ["MCP-Session-Id", "MCP-Protocol-Version"]
}));

app.use("/api/", rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => req.path.startsWith("/device/")
}));

app.get("/", (_req, res) => res.json({ service: "jestem-obok-api", status: "ok" }));
app.get("/health", (_req, res) => res.json({ status: "ok" }));

// Existing chat endpoint is retained.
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
    const reply = completion.choices && completion.choices[0] && completion.choices[0].message && completion.choices[0].message.content;
    if (!reply) return res.status(502).json({ error: "Model nie zwrócił odpowiedzi." });
    return res.json({ reply });
  } catch (error) {
    console.error("Chat request failed:", error.message);
    return res.status(500).json({ error: "Nie udało się teraz uzyskać odpowiedzi. Spróbuj ponownie za chwilę." });
  }
});

// MCP bridge. The laptop agent must separately confirm camera activation locally.
const queues = new Map();
const MAX_QUEUE = 5;
const protocolVersions = new Set(["2025-03-26", "2025-06-18", "2025-11-25"]);

function authorized(req, envName) {
  const token = process.env[envName];
  const given = req.get("authorization") || "";
  if (!token) return false;
  const expected = Buffer.from("Bearer " + token);
  const actual = Buffer.from(given);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function validDevice(id) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}
function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id: id, result: result };
}
function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id == null ? null : id, error: { code: code, message: message } };
}
function queueCommand(deviceId, command) {
  if (!validDevice(deviceId)) throw new Error("Nieprawidłowy identyfikator urządzenia.");
  if (!["camera_on", "camera_off"].includes(command)) throw new Error("Niedozwolone polecenie.");
  const queue = queues.get(deviceId) || [];
  if (queue.length >= MAX_QUEUE) throw new Error("Kolejka poleceń jest pełna.");
  const item = { id: crypto.randomUUID(), command: command, createdAt: new Date().toISOString() };
  queue.push(item);
  queues.set(deviceId, queue);
  return item;
}

app.post("/mcp", (req, res) => {
  if (!authorized(req, "MCP_AUTH_TOKEN")) {
    return res.status(process.env.MCP_AUTH_TOKEN ? 401 : 503)
      .json({ error: process.env.MCP_AUTH_TOKEN ? "unauthorized" : "MCP_AUTH_TOKEN is not configured" });
  }
  const body = req.body;
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return res.status(400).json(jsonRpcError(body && body.id, -32600, "Invalid JSON-RPC request"));
  }
  if (!Object.prototype.hasOwnProperty.call(body, "id")) return res.status(202).end();

  const id = body.id;
  const params = body.params || {};
  if (body.method === "initialize") {
    const requested = params.protocolVersion;
    return res.json(jsonRpcResult(id, {
      protocolVersion: protocolVersions.has(requested) ? requested : "2025-11-25",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "jestem-obok-device-bridge", version: "1.0.0" },
      instructions: "Dostępne są tylko prośby o włączenie lub wyłączenie kamery. Włączenie wymaga lokalnego potwierdzenia TAK na laptopie. Obraz z kamery nie jest przesyłany do serwera."
    }));
  }
  if (body.method === "ping") return res.json(jsonRpcResult(id, {}));
  if (body.method === "tools/list") {
    return res.json(jsonRpcResult(id, { tools: [
      {
        name: "request_camera_on",
        title: "Poproś o włączenie kamery",
        description: "Wysyła prośbę do agenta laptopa. Kamera uruchomi się dopiero po wpisaniu TAK na laptopie. Obraz nie jest przesyłany.",
        inputSchema: {
          type: "object",
          properties: { device_id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" } },
          required: ["device_id"],
          additionalProperties: false
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      },
      {
        name: "request_camera_off",
        title: "Poproś o wyłączenie kamery",
        description: "Wysyła do agenta laptopa polecenie wyłączenia lokalnego podglądu kamery.",
        inputSchema: {
          type: "object",
          properties: { device_id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" } },
          required: ["device_id"],
          additionalProperties: false
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      }
    ] }));
  }
  if (body.method === "tools/call") {
    const name = params.name;
    const args = params.arguments || {};
    const deviceId = args.device_id || "laptop-1";
    if (!validDevice(deviceId)) {
      return res.json(jsonRpcResult(id, { isError: true, content: [{ type: "text", text: "Nieprawidłowy identyfikator urządzenia." }] }));
    }
    const command = name === "request_camera_on" ? "camera_on" :
      name === "request_camera_off" ? "camera_off" : null;
    if (!command) return res.json(jsonRpcError(id, -32602, "Unknown tool"));
    try {
      const queued = queueCommand(deviceId, command);
      const message = command === "camera_on"
        ? "Prośba przekazana agentowi. Kamera uruchomi się dopiero po wpisaniu TAK na laptopie."
        : "Polecenie wyłączenia przekazane agentowi.";
      const response = {
        accepted: true, device_id: deviceId, command: command,
        command_id: queued.id, message: message
      };
      return res.json(jsonRpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(response) }],
        structuredContent: response,
        isError: false
      }));
    } catch (error) {
      return res.json(jsonRpcResult(id, { isError: true, content: [{ type: "text", text: error.message }] }));
    }
  }
  return res.json(jsonRpcError(id, -32601, "Method not found"));
});

// JSON-response MCP transport; no SSE stream is implemented.
app.get("/mcp", (_req, res) => res.status(405).json({ error: "Use POST /mcp with an MCP JSON-RPC request." }));

// Laptop agent polls this endpoint using its separate bearer token.
app.get("/api/device/:id/next", (req, res) => {
  if (!authorized(req, "DEVICE_AGENT_TOKEN")) {
    return res.status(process.env.DEVICE_AGENT_TOKEN ? 401 : 503)
      .json({ error: process.env.DEVICE_AGENT_TOKEN ? "unauthorized" : "DEVICE_AGENT_TOKEN is not configured" });
  }
  const id = req.params.id;
  if (!validDevice(id)) return res.status(400).json({ error: "bad_device_id" });
  const queue = queues.get(id) || [];
  const command = queue.shift() || null;
  queues.set(id, queue);
  res.set("Cache-Control", "no-store");
  return res.json({ command: command });
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log("Jestem obok API listening on " + port));
