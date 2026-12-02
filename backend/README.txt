JESTEM OBOK – BACKEND API

Render:
- Root Directory: backend
- Language: Node
- Build Command: npm install
- Start Command: npm start
- Instance Type: Free, jeśli dostępny

Zmienne środowiskowe w Render (Environment):
- OPENAI_API_KEY = Twój prywatny klucz API (nigdy nie dodawaj go do GitHuba)
- ALLOWED_ORIGIN = https://dariek11.github.io
- OPENAI_MODEL = gpt-4o-mini

Endpointy:
- GET /health
- POST /api/chat
  JSON: {"messages":[{"role":"user","content":"Wiadomość"}]}

Uwaga: backend wymaga jeszcze podłączenia interfejsu aplikacji do adresu Render.
