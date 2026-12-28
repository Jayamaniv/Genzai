require('dns').setServers(['8.8.8.8', '8.8.4.4']);
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));

// ---------- Schemas ----------
const conversationSchema = new mongoose.Schema({
  title: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
const Conversation = mongoose.model('Conversation', conversationSchema);

const messageSchema = new mongoose.Schema({
  conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', default: null, index: true },
  role: { type: String, enum: ['user', 'assistant'], required: true },
  content: { type: String, required: true },
  hasImage: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});
const Message = mongoose.model('Message', messageSchema);

const todoSchema = new mongoose.Schema({
  title: { type: String, required: true },
  dueAt: { type: Date, default: null },
  done: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});
const Todo = mongoose.model('Todo', todoSchema);

// ---------- MongoDB ----------
// Pazhaya messages (chat id illadhadhu) ellathayum oru chat la podum
async function moveOldMessages() {
  const old = await Message.exists({ conversationId: null });
  if (!old) return;
  const conv = await Conversation.create({ title: 'Pazhaya chat' });
  await Message.updateMany({ conversationId: null }, { conversationId: conv._id });
  console.log('Old messages moved');
}

mongoose
  .connect(process.env.MONGODB_URL)
  .then(async () => {
    console.log('MongoDB connected');
    await moveOldMessages();
  })
  .catch((err) => console.log('MongoDB error:', err));

// ---------- Conversation helpers ----------
async function findConversation(id) {
  if (!id || !mongoose.isValidObjectId(id)) return null;
  return Conversation.findById(id);
}

// Chat illana pudhusa create pannum, apram rendu messages um save pannum
async function saveTurn(conv, title, userText, aiText, hasImage = false) {
  const chat = conv || (await Conversation.create({ title: title.slice(0, 40) }));
  await Message.create({ conversationId: chat._id, role: 'user', content: userText, hasImage });
  await Message.create({ conversationId: chat._id, role: 'assistant', content: aiText });
  await Conversation.updateOne({ _id: chat._id }, { updatedAt: new Date() });
  return String(chat._id);
}

// ---------- Gemini ----------
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || '';

const SYSTEM_PROMPT = `
You are Genz AI, a fun, friendly Gen Z companion for casual chit-chat.
Keep replies short (2-4 lines), witty, warm, and use emojis sparingly.
You are a companion only, so don't act like a formal assistant.

Translation rules:
- If the user asks you to translate something, put the translation first on its own line.
- Translate into the language the user asks for, written in that language's own script.
- If that script is not English letters (Tamil, Hindi, Malayalam, Telugu, Kannada etc.), add the pronunciation in English letters in brackets on the next line.
- Then add one short fun comment in the reply language.

Image rules:
- If the user sends an image, look at it and react like a friend would: notice details, compliment or tease playfully, answer any question about it.
- If the image has text in another language, you can read and translate it using the translation rules.
- Keep it short and fun, same 2-4 line style.

To-do rules:
- If the user clearly asks you to add, remember or schedule a task or reminder, confirm it in 1-2 short lines, then add this tag at the very end of your reply, on its own line:
[[TODO: {"title": "short task title", "due": "ISO date-time with +05:30 offset, or null"}]]
- Use one tag per task. Never use the tag unless the user wants a task added. Never mention or explain the tag.
- Work out due dates from the current date/time given below ("naalaiku", "tomorrow", "Friday" etc). If only a date is given with no time, use 09:00 that day. If no date at all, use null.
- If the user asks what is pending, answer from the pending list below. If the list is empty, say there is nothing pending.
`;

const LANG_RULES = {
  auto: 'Reply in the same language and script the user uses. If they mix Tamil and English in English letters, reply in Tanglish.',
  tanglish: 'Always reply in Tanglish: Tamil written in English letters, mixed naturally with some English words. Never use Tamil script.',
  tamil: 'Always reply in Tamil using Tamil script (தமிழ்), even if the user writes in English.',
  english: 'Always reply in simple, casual English, even if the user writes in another language.',
  hindi: 'Always reply in Hindi using Devanagari script, even if the user writes in another language.',
  malayalam: 'Always reply in Malayalam using Malayalam script, even if the user writes in another language.',
  telugu: 'Always reply in Telugu using Telugu script, even if the user writes in another language.',
  kannada: 'Always reply in Kannada using Kannada script, even if the user writes in another language.',
};

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ALLOWED_AUDIO_TYPES = ['audio/mp4', 'audio/m4a', 'audio/webm', 'audio/wav', 'audio/mpeg'];

const fmtIST = (d) =>
  new Date(d).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

// Ippo time + pending todos Gemini ku kudukrom
async function buildContext() {
  const pending = await Todo.find({ done: false }).sort({ createdAt: 1 }).limit(20);
  const list = pending.length
    ? pending.map((t, i) => `${i + 1}. ${t.title}${t.dueAt ? ` (due ${fmtIST(t.dueAt)})` : ''}`).join('\n')
    : '(none)';
  return `Current date/time (IST): ${fmtIST(new Date())}\nPending to-dos:\n${list}`;
}

const getModel = (lang, modelName, context) =>
  genAI.getGenerativeModel(
    {
      model: modelName,
      systemInstruction: `${SYSTEM_PROMPT}\n${context}\nLanguage rule (most important): ${LANG_RULES[lang]}`,
    },
    { timeout: 60000 }
  );

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isRetryable = (err) => {
  const msg = String(err.message || '');
  return (
    [429, 500, 503].includes(err.status) ||
    err.name === 'AbortError' ||
    msg.includes('aborted') ||
    msg.includes('fetch failed')
  );
};

// Retry + fallback model, chat and voice rendukkum common
async function withRetry(run) {
  const models = [MODEL_NAME, FALLBACK_MODEL].filter(Boolean);
  let lastErr;

  for (const modelName of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await run(modelName);
      } catch (err) {
        lastErr = err;
        console.log(`Gemini try ${attempt} (${modelName}) failed:`, err.status || err.message);
        if (!isRetryable(err)) throw err;
        if (attempt < 2) await sleep(1500);
      }
    }
  }
  throw lastErr;
}

const askGemini = (lang, history, parts, context) =>
  withRetry(async (modelName) => {
    const chat = getModel(lang, modelName, context).startChat({ history });
    const result = await chat.sendMessage(parts);
    return result.response.text();
  });

// Voice -> text
const transcribeAudio = (audio, mimeType, lang) =>
  withRetry(async (modelName) => {
    const scriptRule =
      lang === 'auto' || lang === 'tanglish'
        ? 'If the speech is Tamil or Tamil mixed with English, write it in Tanglish (English letters).'
        : 'Write each language in its normal script.';
    const model = genAI.getGenerativeModel({ model: modelName }, { timeout: 60000 });
    const result = await model.generateContent([
      { inlineData: { data: audio, mimeType } },
      {
        text: `Transcribe this audio exactly as spoken. Do not reply to it or translate it. ${scriptRule} Return only the transcript. If there is no clear speech, return [[EMPTY]].`,
      },
    ]);
    return result.response.text().trim();
  });

// Reply la irukkura [[TODO: {...}]] tag ah eduthu, clean text + todos return pannum
const TODO_TAG = /\[\[TODO:\s*(\{[\s\S]*?\})\s*\]\]/g;

function extractTodos(text) {
  const todos = [];
  const clean = text
    .replace(TODO_TAG, (_, json) => {
      try {
        const o = JSON.parse(json);
        const title = String(o.title || '').trim();
        if (title) {
          const due = o.due ? new Date(o.due) : null;
          todos.push({
            title: title.slice(0, 200),
            dueAt: due && !isNaN(due.getTime()) ? due : null,
          });
        }
      } catch (e) {
        console.log('Todo parse fail:', json);
      }
      return '';
    })
    .trim();
  return { clean, todos };
}

// ---------- Health check ----------
app.get('/', (req, res) => {
  res.send('Genz AI backend running ✅');
});

// ---------- Voice route ----------
app.post('/api/transcribe', async (req, res) => {
  try {
    const audio = req.body.audio;
    const lang = LANG_RULES[req.body.language] ? req.body.language : 'auto';
    const mimeType = ALLOWED_AUDIO_TYPES.includes(req.body.mimeType) ? req.body.mimeType : 'audio/mp4';

    if (!audio) return res.status(400).json({ reply: 'Audio varala da 😅' });

    const raw = await transcribeAudio(audio, mimeType, lang);
    const text = raw.includes('[[EMPTY]]') ? '' : raw;
    res.json({ text });
  } catch (err) {
    console.log('Transcribe error:', err);
    res.status(500).json({ reply: 'Voice puriyala 😕 Innoru thadava try pannunga.' });
  }
});

// ---------- Chat route ----------
app.post('/api/chat', async (req, res) => {
  try {
    const userMessage = (req.body.message || '').trim();
    const lang = LANG_RULES[req.body.language] ? req.body.language : 'auto';
    const image = req.body.image;
    const mimeType = ALLOWED_IMAGE_TYPES.includes(req.body.mimeType) ? req.body.mimeType : 'image/jpeg';

    if (!userMessage && !image) {
      return res.status(400).json({ reply: 'Empty message da 😅' });
    }

    const conv = await findConversation(req.body.conversationId);
    const recent = conv
      ? await Message.find({ conversationId: conv._id }).sort({ createdAt: -1 }).limit(10)
      : [];
    let history = recent.reverse().map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
    while (history.length && history[0].role !== 'user') history.shift();

    const parts = [];
    if (image) parts.push({ inlineData: { data: image, mimeType } });
    parts.push({ text: userMessage || 'Indha image-ah paathu friend maari react pannu.' });

    const context = await buildContext();
    const rawReply = await askGemini(lang, history, parts, context);

    const { clean, todos } = extractTodos(rawReply);
    const reply = clean || (todos.length ? 'Add pannitten ✅' : rawReply);

    let todosChanged = false;
    if (todos.length) {
      await Todo.insertMany(todos);
      todosChanged = true;
    }

    const savedText = image ? `[📷 Image anupinen] ${userMessage}`.trim() : userMessage;
    const conversationId = await saveTurn(conv, userMessage || 'Image chat', savedText, reply, !!image);

    res.json({ reply, todosChanged, conversationId });
  } catch (err) {
    console.log('Chat error:', err);

    const msg = String(err.message || '');
    if (err.status === 503 || err.status === 429 || err.name === 'AbortError' || msg.includes('aborted')) {
      return res.status(503).json({ reply: 'Genz AI ku ippo konjam rush ah irukku 😮‍💨 Oru 1-2 min la try pannunga!' });
    }
    if (msg.includes('fetch failed')) {
      return res.status(502).json({ reply: 'Laptop la internet weak ah irukku pola 📶 Hotspot check pannunga.' });
    }
    res.status(500).json({ reply: 'Something went wrong 😕 Konjam apram try pannunga.' });
  }
});

// ---------- Image generate route (Cloudflare FLUX) ----------
const CF_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

app.post('/api/image', async (req, res) => {
  try {
    const prompt = (req.body.prompt || '').trim();
    if (!prompt) {
      return res.status(400).json({ reply: 'Enna image venum nu sollu da 😅' });
    }

    const r = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/ai/run/${CF_IMAGE_MODEL}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.CF_API_TOKEN}`,
        },
        body: JSON.stringify({ prompt, steps: 4 }),
        signal: AbortSignal.timeout(90000),
      }
    );

    const data = await r.json();

    if (!r.ok || !data.success) {
      console.log('Image API error:', r.status, JSON.stringify(data));
      if (r.status === 429) {
        return res.status(429).json({ reply: 'Innaiku image limit mudinjidhu 😅 Naalaiku try pannunga.' });
      }
      return res.status(502).json({ reply: 'Image generate aagala 😕 Konjam apram try pannunga.' });
    }

    const b64 = data.result?.image;
    if (!b64) {
      console.log('No image in response:', JSON.stringify(data));
      return res.json({ reply: 'Indha prompt ku image varala 😅 Vera maari try pannunga.' });
    }

    const conv = await findConversation(req.body.conversationId);
    const conversationId = await saveTurn(
      conv,
      prompt,
      `[🎨 Image kettaen] ${prompt}`,
      '[🎨 Image generate pannen]'
    );

    res.json({
      reply: 'Idho un image 🎨',
      image: `data:image/jpeg;base64,${b64}`,
      conversationId,
    });
  } catch (err) {
    console.log('Image error:', err);
    res.status(500).json({ reply: 'Image generate pannum bodhu error 😕 Konjam apram try pannunga.' });
  }
});

// ---------- Conversation routes ----------
app.get('/api/conversations', async (req, res) => {
  try {
    const list = await Conversation.find().sort({ updatedAt: -1 }).limit(100);
    res.json(list);
  } catch (err) {
    console.log('Chat list error:', err);
    res.status(500).json({ reply: 'Chat list load aagala 😕' });
  }
});

app.get('/api/conversations/:id/messages', async (req, res) => {
  try {
    const messages = await Message.find({ conversationId: req.params.id })
      .sort({ createdAt: -1 })
      .limit(200);
    res.json(messages.reverse());
  } catch (err) {
    console.log('Chat open error:', err);
    res.status(400).json({ reply: 'Chat open aagala 😕' });
  }
});

app.delete('/api/conversations/:id', async (req, res) => {
  try {
    await Message.deleteMany({ conversationId: req.params.id });
    await Conversation.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.log('Chat delete error:', err);
    res.status(400).json({ reply: 'Delete aagala 😕' });
  }
});

// ---------- Todo routes ----------
app.get('/api/todos', async (req, res) => {
  try {
    const todos = await Todo.find().sort({ createdAt: -1 }).limit(100);
    // Pending munnadi (due soon first), done kadaisila
    todos.sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const ad = a.dueAt ? a.dueAt.getTime() : Infinity;
      const bd = b.dueAt ? b.dueAt.getTime() : Infinity;
      return ad - bd;
    });
    res.json(todos);
  } catch (err) {
    console.log('Todo list error:', err);
    res.status(500).json({ reply: 'Todo load aagala 😕' });
  }
});

app.patch('/api/todos/:id/toggle', async (req, res) => {
  try {
    const todo = await Todo.findById(req.params.id);
    if (!todo) return res.status(404).json({ reply: 'Task kedaikala 😕' });
    todo.done = !todo.done;
    await todo.save();
    res.json(todo);
  } catch (err) {
    console.log('Todo toggle error:', err);
    res.status(400).json({ reply: 'Update aagala 😕' });
  }
});

app.delete('/api/todos/:id', async (req, res) => {
  try {
    await Todo.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.log('Todo delete error:', err);
    res.status(400).json({ reply: 'Delete aagala 😕' });
  }
});

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ reply: 'File romba perusa irukku da 😅 Chinnadha try pannunga.' });
  }
  next(err);
});

// ---------- Start ----------
const PORT = process.env.PORT || 5000;
app.listen(PORT, '0.0.0.0', () => console.log(`Server listening on ${PORT}`));