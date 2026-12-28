import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import Constants from 'expo-constants';
import { Contact, ContactField } from 'expo-contacts';
import { requestPermissionsAsync as requestContactsPermission } from 'expo-contacts/legacy';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import * as Speech from 'expo-speech';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { useEffect, useRef, useState } from 'react';
// @ts-ignore -- react-native types are resolved by the Expo bundler at runtime
import { Alert, AppState, FlatList, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';

// Laptop IP ah Expo kitta irundhu automatic ah edukurom
const hostUri = Constants.expoConfig?.hostUri ?? '';
const LAPTOP_IP = hostUri.split(':')[0] || 'localhost';
const BASE_URL = `http://${LAPTOP_IP}:5000`;
const API_URL = `${BASE_URL}/api/chat`;
const IMAGE_API_URL = `${BASE_URL}/api/image`;
const VOICE_API_URL = `${BASE_URL}/api/transcribe`;
const TODO_API_URL = `${BASE_URL}/api/todos`;
const CHATS_API_URL = `${BASE_URL}/api/conversations`;
console.log('API_URL:', API_URL);

const MAX_IMG_WIDTH = 1024;
const LOGO = require('../../assets/images/logo.jpeg');

// Theme colors
const C = {
  bg: '#090006',
  drawer: '#240C12',
  surface: '#2A0F15',
  maroon: '#4E1D26',
  cream: '#EBE3D8',
  blue: '#B4C7D6',
  ink: '#3A121B',
  off: '#5C3A42',
};

const WAKE_RE = /\b(?:hey|hi|hay)[\s,]*(?:bro|bru|brother|bruh)\b/i;

// Channel successful ah create aanaa mattum true aagum
let channelReady = false;

// App open la irukkum bodhum notification kaattanum
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

type Msg = { id: string; role: 'user' | 'ai'; text: string; image?: string };
type Lang = { code: string; label: string; icon: string };
type PickedImg = { uri: string; base64: string; mimeType: string };
type Todo = { _id: string; title: string; dueAt: string | null; done: boolean };
type Chat = { _id: string; title: string };

const WELCOME: Msg = { id: '0', role: 'ai', text: 'Hey! Naan Genz AI. Enna vishayam? 😄' };

const LANGS: Lang[] = [
  { code: 'auto', label: 'Auto', icon: '🌐' },
  { code: 'tanglish', label: 'Tanglish', icon: '😎' },
  { code: 'tamil', label: 'தமிழ் (Tamil)', icon: '🌺' },
  { code: 'english', label: 'English', icon: '🔤' },
  { code: 'hindi', label: 'हिन्दी (Hindi)', icon: '🪔' },
  { code: 'malayalam', label: 'മലയാളം (Malayalam)', icon: '🌴' },
  { code: 'telugu', label: 'తెలుగు (Telugu)', icon: '🌶️' },
  { code: 'kannada', label: 'ಕನ್ನಡ (Kannada)', icon: '🌼' },
];

// ---------- Call command ----------
// "Amma-ku call pannu" / "call Amma" maari irundha peru return pannum
const getCallName = (text: string): string | null => {
  const t = text
    .trim()
    .replace(/[.!?,]+$/, '')
    .replace(/^(?:hey\s+)?(?:bro|genz(?:\s*ai)?)[,\s]+/i, '');

  const match =
    t.match(/^(.+?)\s*-?\s*(?:u?kk?u)\s+(?:oru\s+)?(?:call|phone)\s*(?:pannunga|panunga|pannu|panu|podu)(?:\s+(?:da|pa|please))?$/i) ||
    t.match(/^(?:please\s+)?call\s+(?:to\s+)?(.+?)(?:\s+(?:pannunga|pannu|please))?$/i);
  if (!match) return null;

  const name = match[1].replace(/^my\s+/i, '').trim();
  // Reminder / normal sentence ah irundha AI kitta pogattum
  const notName = /\d|\b(me|back|it|pann\w*|remind\w*|naalai\w*|nalai\w*|innai\w*|manikku|later|tomorrow|today|at)\b/i;
  if (!name || name.split(/\s+/).length > 3 || notName.test(name)) return null;
  return name;
};

// ---------- Voice ----------
// Text la irukkura script ah paathu voice language select pannum
const speechLang = (text: string) => {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0C80-\u0CFF]/.test(text)) return 'kn-IN';
  if (/[\u0D00-\u0D7F]/.test(text)) return 'ml-IN';
  return 'en-IN';
};

// AI pesum bodhu wake word mic ah pause panna
let speakingListener: (v: boolean) => void = () => {};
let speechId = 0;

const speak = (text: string) => {
  // Emoji ah padikka koodadhu
  const clean = text.replace(/[\uD800-\uDFFF\u2600-\u27BF\uFE0F\u200D]/g, '').trim();
  Speech.stop();
  if (!clean) return;
  const id = ++speechId;
  const done = () => {
    if (id === speechId) speakingListener(false);
  };
  speakingListener(true);
  Speech.speak(clean, {
    language: speechLang(clean),
    rate: 1.0,
    onDone: done,
    onStopped: done,
    onError: done,
  });
};

const formatDue = (iso: string | null) => {
  if (!iso) return 'No time';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
};

// Pending todos ku (future time irundha) reminder schedule pannum
const syncReminders = async (list: Todo[]) => {
  try {
    const current = await Notifications.getPermissionsAsync();
    let granted = current.granted;
    if (!granted) {
      const asked = await Notifications.requestPermissionsAsync();
      granted = asked.granted;
    }
    if (!granted) return;

    await Notifications.cancelAllScheduledNotificationsAsync();

    const now = Date.now();
    for (const t of list) {
      if (t.done || !t.dueAt) continue;
      const when = new Date(t.dueAt).getTime();
      if (isNaN(when) || when <= now) continue;

      const trigger: any = {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(when),
      };
      if (channelReady) trigger.channelId = 'reminders';

      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Genz AI Reminder',
          body: t.title,
          sound: true,
        },
        trigger,
      });
    }
  } catch (err) {
    console.log('Reminder sync error:', err);
  }
};

// Mic symbol, shapes vechu draw pannadhu
const MicIcon = () => (
  <View style={styles.micIcon}>
    <View style={styles.micHead} />
    <View style={styles.micArc} />
    <View style={styles.micStem} />
    <View style={styles.micBase} />
  </View>
);

export default function ChatScreen() {
  const [messages, setMessages] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [lang, setLang] = useState<Lang>(LANGS[0]);
  const [langOpen, setLangOpen] = useState(false);
  const [pickedImg, setPickedImg] = useState<PickedImg | null>(null);
  const [preparingImg, setPreparingImg] = useState(false);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [todoOpen, setTodoOpen] = useState(false);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [wakeOn, setWakeOn] = useState(false);
  const [awake, setAwake] = useState(false);
  const [heard, setHeard] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [micStarting, setMicStarting] = useState(false);
  const [appActive, setAppActive] = useState(true);
  const [restartTick, setRestartTick] = useState(0);
  const voiceRef = useRef(false);
  const micLock = useRef(false);
  const sessionRef = useRef(false);
  const awakeRef = useRef(false);
  const awakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<Msg>>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const pendingCount = todos.filter((t) => !t.done).length;
  const busy = loading || preparingImg || chatLoading || transcribing;
  const shouldListen = wakeOn && appActive && !busy && !recording && !micStarting && !speaking;
  // Welcome message mattum irundha logo screen kaattum
  const isHome = messages.length === 1 && messages[0].id === '0';

  const addMsg = (role: 'user' | 'ai', text: string, image?: string) =>
    setMessages((prev) => [
      ...prev,
      { id: Date.now().toString() + role + Math.random(), role, text, image },
    ]);

  // AI reply ah kaattum, voice on la irundha padikkum
  const addReply = (text: string, image?: string) => {
    addMsg('ai', text, image);
    if (voiceRef.current) speak(text);
  };

  const toggleVoice = () => {
    const next = !voiceOn;
    setVoiceOn(next);
    voiceRef.current = next;
    if (!next) Speech.stop();
  };

  // Bubble tap: pesitu irundha niruthum, illana padikkum
  const tapBubble = async (text: string) => {
    if (await Speech.isSpeakingAsync()) {
      Speech.stop();
    } else {
      speak(text);
    }
  };

  const chooseLang = (l: Lang) => {
    setLang(l);
    setLangOpen(false);
    addMsg('ai', `${l.icon} Language: ${l.label} ku maathiten ✅`);
  };

  // ---------- Call ----------
  const dial = async (name: string, number: string) => {
    try {
      addReply(`${name} ku dialer open panren, call button thattunga 📞`);
      await Linking.openURL(`tel:${number.replace(/[^\d+*#]/g, '')}`);
    } catch (err) {
      console.log('Dial error:', err);
      addMsg('ai', 'Dialer open aagala 😕');
    }
  };

  const makeCall = async (name: string) => {
    try {
      const perm = await requestContactsPermission();
      if (!perm.granted) {
        addMsg('ai', 'Contacts permission kudunga da, appo dhaan number theda mudiyum 🙏');
        return;
      }

      const found = await Contact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES], { name });
      const list = found
        .filter((c) => c.phones?.[0]?.number)
        .map((c) => ({ name: c.fullName ?? name, number: c.phones[0].number as string }));

      if (!list.length) {
        addReply(`"${name}" nu contact kedaikala 😕 Contacts la irukkura peru sollunga.`);
        return;
      }

      const exact = list.filter((c) => c.name.toLowerCase() === name.toLowerCase());
      if (exact.length === 1 || list.length === 1) {
        const c = exact[0] ?? list[0];
        await dial(c.name, c.number);
      } else if (list.length === 2) {
        Alert.alert('Yaarukku call pannanum?', undefined, [
          ...list.map((c) => ({ text: c.name, onPress: () => dial(c.name, c.number) })),
          { text: 'Venaam', style: 'cancel' as const },
        ]);
      } else {
        const names = list.slice(0, 5).map((c) => c.name).join(', ');
        addReply(`Niraya per irukkanga: ${names}. Full name sollunga 😅`);
      }
    } catch (err) {
      console.log('Call error:', err);
      addMsg('ai', 'Contacts theda mudiyala 😕 Innoru thadava try pannunga.');
    }
  };

  // ---------- Menu + Chat history ----------
  const fetchChats = async () => {
    try {
      const res = await fetch(CHATS_API_URL);
      const data = await res.json();
      if (Array.isArray(data)) setChats(data);
    } catch (err) {
      console.log('Chat list error:', err);
    }
  };

  const openDrawer = () => {
    Keyboard.dismiss();
    fetchChats();
    fetchTodos();
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    setLangOpen(false);
    setDrawerOpen(false);
  };

  const newChat = () => {
    Speech.stop();
    setChatId(null);
    setMessages([WELCOME]);
    setInput('');
    setPickedImg(null);
    closeDrawer();
  };

  const openChat = async (id: string) => {
    Speech.stop();
    closeDrawer();
    setChatLoading(true);
    try {
      const res = await fetch(`${CHATS_API_URL}/${id}/messages`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error('Bad response');
      setMessages(
        data.map((m: any): Msg => ({
          id: m._id,
          role: m.role === 'assistant' ? 'ai' : 'user',
          text: m.content,
        }))
      );
      setChatId(id);
      setPickedImg(null);
    } catch (err) {
      console.log('Chat open error:', err);
      addMsg('ai', 'Chat open aagala 😕 Backend check pannunga.');
    } finally {
      setChatLoading(false);
    }
  };

  const deleteChat = async (id: string) => {
    try {
      await fetch(`${CHATS_API_URL}/${id}`, { method: 'DELETE' });
      if (id === chatId) {
        setChatId(null);
        setMessages([WELCOME]);
      }
    } catch (err) {
      console.log('Chat delete error:', err);
    }
    fetchChats();
  };

  const confirmDelete = (c: Chat) =>
    Alert.alert('Chat delete pannava?', c.title, [
      { text: 'Venaam', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => deleteChat(c._id) },
    ]);

  // ---------- Todos ----------
  const fetchTodos = async () => {
    try {
      const res = await fetch(TODO_API_URL);
      const data = await res.json();
      if (Array.isArray(data)) {
        setTodos(data);
        syncReminders(data);
      }
    } catch (err) {
      console.log('Todo fetch error:', err);
    }
  };

  useEffect(() => {
    (async () => {
      // Channel fail aanaalum app continue aaganum
      if (Platform.OS === 'android') {
        try {
          await Notifications.setNotificationChannelAsync('reminders', {
            name: 'Reminders',
            importance: Notifications.AndroidImportance.HIGH,
          });
          channelReady = true;
        } catch (err) {
          console.log('Channel create error:', err);
        }
      }
      fetchTodos();
    })();
  }, []);

  const toggleTodo = async (id: string) => {
    try {
      await fetch(`${TODO_API_URL}/${id}/toggle`, { method: 'PATCH' });
    } catch (err) {
      console.log('Todo toggle error:', err);
    }
    fetchTodos();
  };

  const deleteTodo = async (id: string) => {
    try {
      await fetch(`${TODO_API_URL}/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.log('Todo delete error:', err);
    }
    fetchTodos();
  };

  const openTodos = () => {
    closeDrawer();
    fetchTodos();
    setTodoOpen(true);
  };

  // ---------- Image pick ----------
  const pickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      addMsg('ai', 'Gallery permission kudunga da, appo dhaan image paaka mudiyum 🙏');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
    });
    if (result.canceled) return;

    const asset = result.assets[0];
    setPreparingImg(true);

    try {
      const context = ImageManipulator.manipulate(asset.uri);
      if ((asset.width ?? 0) > MAX_IMG_WIDTH) {
        context.resize({ width: MAX_IMG_WIDTH });
      }
      const rendered = await context.renderAsync();
      const saved = await rendered.saveAsync({
        format: SaveFormat.JPEG,
        compress: 0.7,
        base64: true,
      });

      if (!saved.base64) throw new Error('No base64');

      setPickedImg({ uri: saved.uri, base64: saved.base64, mimeType: 'image/jpeg' });
    } catch (err) {
      console.log('Image resize error:', err);
      addMsg('ai', 'Image load aagala 😕 Innoru image try pannunga.');
    } finally {
      setPreparingImg(false);
    }
  };

  // ---------- Send ----------
  // voiceText vandha adha anuppum, illana type pannadha anuppum
  const sendMessage = async (voiceText?: string) => {
    const text = (voiceText ?? input).trim();
    if ((!text && !pickedImg) || busy) return;

    Speech.stop();
    const img = pickedImg;
    addMsg('user', text, img?.uri);
    if (voiceText === undefined) setInput('');
    setPickedImg(null);

    // Call command na server ku poga vendam
    const callName = !img ? getCallName(text) : null;
    if (callName) {
      await makeCall(callName);
      return;
    }

    setLoading(true);

    // "/img ..." nu type pannaa image generate
    const isImageGen = !img && text.toLowerCase().startsWith('/img ');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), isImageGen ? 120000 : 150000);

    try {
      if (isImageGen) {
        const res = await fetch(IMAGE_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: text.slice(5).trim(), conversationId: chatId }),
          signal: controller.signal,
        });
        const data = await res.json();
        addReply(data.reply ?? '', data.image);
        if (data.conversationId) setChatId(data.conversationId);
      } else {
        const res = await fetch(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            language: lang.code,
            image: img?.base64,
            mimeType: img?.mimeType,
            conversationId: chatId,
          }),
          signal: controller.signal,
        });
        const data = await res.json();
        addReply(data.reply ?? 'Hmm, reply sariya varala 😅');
        if (data.conversationId) setChatId(data.conversationId);
        if (data.todosChanged) fetchTodos();
      }
    } catch (err: any) {
      console.log('Fetch error:', err);
      if (err?.name === 'AbortError') {
        addMsg('ai', 'Romba late aagudhu da ⏳ Konjam apram try pannunga.');
      } else {
        addMsg('ai', 'Server connect aagala da 😕 Backend running ah check pannunga.');
      }
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  };

  // ---------- Wake word ----------
  const sleepNow = () => {
    if (awakeTimer.current) clearTimeout(awakeTimer.current);
    awakeRef.current = false;
    setAwake(false);
  };

  // "Hey Bro" mattum sonnaa 10 sec command ku wait pannum
  const wakeUp = () => {
    sleepNow();
    awakeRef.current = true;
    setAwake(true);
    awakeTimer.current = setTimeout(sleepNow, 10000);
  };

  const stopListening = () => {
    if (sessionRef.current) ExpoSpeechRecognitionModule.abort();
  };

  const toggleWake = async () => {
    if (wakeOn) {
      setWakeOn(false);
      setHeard('');
      sleepNow();
      return;
    }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      addMsg('ai', 'Mic permission kudunga da, appo dhaan "Hey Bro" kekka mudiyum 🙏');
      return;
    }
    setWakeOn(true);
  };

  useEffect(() => {
    speakingListener = setSpeaking;
    const sub = AppState.addEventListener('change', (state: string) => setAppActive(state === 'active'));
    return () => {
      speakingListener = () => {};
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (!shouldListen) return;
    const timer = setTimeout(() => {
      try {
        sessionRef.current = true;
        ExpoSpeechRecognitionModule.start({
          lang: 'en-IN',
          continuous: true,
          interimResults: false,
          contextualStrings: ['Hey Bro'],
        });
      } catch (err) {
        sessionRef.current = false;
        console.log('Wake start error:', err);
      }
    }, 600);
    return () => {
      clearTimeout(timer);
      stopListening();
    };
  }, [shouldListen, restartTick]);

  useSpeechRecognitionEvent('result', (event) => {
    if (!event.isFinal || !shouldListen) return;
    const said = event.results[0]?.transcript?.trim();
    if (!said) return;
    setHeard(said);

    const match = said.match(WAKE_RE);
    if (match) {
      const command = said.slice((match.index ?? 0) + match[0].length).replace(/^[\s,.!?]+/, '');
      if (command) {
        sleepNow();
        sendMessage(command);
      } else {
        wakeUp();
      }
    } else if (awakeRef.current) {
      sleepNow();
      sendMessage(said);
    }
  });

  useSpeechRecognitionEvent('end', () => {
    sessionRef.current = false;
    setRestartTick((n) => n + 1);
  });

  useSpeechRecognitionEvent('error', (event) => {
    console.log('Wake error:', event.error, event.message);
    if (['not-allowed', 'service-not-allowed', 'language-not-supported'].includes(event.error)) {
      setWakeOn(false);
      addMsg('ai', `Wake word start aagala 😕 (${event.error})`);
    }
  });

  // ---------- Mic ----------
  const startRecording = async () => {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        addMsg('ai', 'Mic permission kudunga da, appo dhaan kekka mudiyum 🙏');
        return;
      }
      Speech.stop();
      // Wake word mic ah release pannanum
      setMicStarting(true);
      sleepNow();
      stopListening();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecording(true);
    } catch (err) {
      console.log('Record start error:', err);
      addMsg('ai', 'Mic start aagala 😕 Innoru thadava try pannunga.');
    } finally {
      setMicStarting(false);
    }
  };

  const stopRecording = async () => {
    setRecording(false);
    setTranscribing(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150000);

    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      if (!recorder.uri) throw new Error('No recording');

      const audio = await new File(recorder.uri).base64();
      const res = await fetch(VOICE_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio, mimeType: 'audio/mp4', language: lang.code }),
        signal: controller.signal,
      });
      const data = await res.json();

      if (data.text) {
        await sendMessage(data.text);
      } else {
        addMsg('ai', data.reply ?? 'Edhuvum kekkala da 😅 Konjam sathama pesunga.');
      }
    } catch (err) {
      console.log('Voice error:', err);
      addMsg('ai', 'Voice anuppa mudiyala 😕 Backend check pannunga.');
    } finally {
      clearTimeout(timer);
      setTranscribing(false);
    }
  };

  const toggleMic = async () => {
    if (micLock.current) return;
    micLock.current = true;
    try {
      if (recording) await stopRecording();
      else await startRecording();
    } finally {
      micLock.current = false;
    }
  };

  // ---------- Side menu options ----------
  const menuHeader = (
    <View>
      <Text style={styles.drawerTitle}>GenZ AI</Text>
      <TouchableOpacity style={styles.newChatBtn} onPress={newChat}>
        <Text style={styles.newChatText}>+ New chat</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.menuRow} onPress={() => setLangOpen(!langOpen)}>
        <Text style={styles.optionText}>Language: {lang.label}</Text>
        <Text style={styles.arrow}>{langOpen ? '▴' : '▾'}</Text>
      </TouchableOpacity>
      {langOpen ? (
        <View style={styles.dropdown}>
          {LANGS.map((l) => (
            <TouchableOpacity
              key={l.code}
              style={[styles.option, l.code === lang.code && styles.optionActive]}
              onPress={() => chooseLang(l)}
            >
              <Text style={styles.optionText}>{l.icon}  {l.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      <View style={styles.menuRow}>
        <Text style={styles.optionText}>Voice mode</Text>
        <Switch
          value={voiceOn}
          onValueChange={toggleVoice}
          trackColor={{ false: C.off, true: C.blue }}
          thumbColor={voiceOn ? C.ink : C.cream}
        />
      </View>

      <View style={styles.menuRow}>
        <Text style={styles.optionText}>Wake mode</Text>
        <Switch
          value={wakeOn}
          onValueChange={toggleWake}
          trackColor={{ false: C.off, true: C.blue }}
          thumbColor={wakeOn ? C.ink : C.cream}
        />
      </View>

      <TouchableOpacity style={styles.menuRow} onPress={openTodos}>
        <Text style={styles.optionText}>To-do list</Text>
        <Text style={styles.arrow}>{pendingCount}  ›</Text>
      </TouchableOpacity>

      <View style={styles.divider} />
      <Text style={styles.sectionLabel}>Chat history</Text>
    </View>
  );

  return (
    <KeyboardAvoidingView style={styles.container} behavior="padding">
      <View style={styles.header}>
        <TouchableOpacity style={styles.menuBtn} onPress={openDrawer} disabled={busy || recording}>
          <View style={styles.menuLine} />
          <View style={styles.menuLine} />
          <View style={styles.menuLine} />
        </TouchableOpacity>
        <Text style={styles.title}>{isHome ? '' : 'GenZ AI'}</Text>
        <View style={styles.headerSpace} />
      </View>

      <FlatList
        ref={listRef}
        style={styles.flex}
        data={isHome ? [] : messages}
        keyExtractor={(item: Msg) => item.id}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        onLayout={() => {
          if (!isHome) listRef.current?.scrollToEnd({ animated: true });
        }}
        onContentSizeChange={() => {
          if (!isHome) listRef.current?.scrollToEnd({ animated: true });
        }}
        ListEmptyComponent={
          <View style={styles.home}>
            <Image source={LOGO} style={styles.logo} />
            <Text style={styles.homeTitle}>Enna vishayam, bro?</Text>
            <Text style={styles.homeSub}>"Hey Bro" nu koopdu, illa type pannu</Text>
          </View>
        }
        renderItem={({ item }: { item: Msg }) => (
          <Pressable
            style={[styles.bubble, item.role === 'user' ? styles.userBubble : styles.aiBubble]}
            onPress={item.role === 'ai' && !recording ? () => tapBubble(item.text) : undefined}
          >
            {item.image ? <Image source={{ uri: item.image }} style={styles.chatImg} /> : null}
            {item.text ? (
              <Text style={[styles.msgText, item.role === 'user' && styles.userText]}>{item.text}</Text>
            ) : null}
          </Pressable>
        )}
        ListFooterComponent={
          loading ? (
            <View style={[styles.bubble, styles.aiBubble]}>
              <Text style={styles.msgText}>typing...</Text>
            </View>
          ) : undefined
        }
      />

      {wakeOn && !recording && !busy ? (
        <Text style={styles.statusText}>
          {awake ? 'Sollunga, kekkuren...' : `"Hey Bro" sollunga${heard ? ` (ketadhu: ${heard})` : ''}`}
        </Text>
      ) : null}

      {preparingImg ? (
        <Text style={styles.statusText}>Image ready pannikitu irukken...</Text>
      ) : null}

      {recording ? (
        <Text style={styles.statusText}>Kettutu irukken... mudinja stop button thattunga</Text>
      ) : null}

      {transcribing && !loading ? (
        <Text style={styles.statusText}>Purinjikitu irukken...</Text>
      ) : null}

      {pickedImg ? (
        <View style={styles.previewRow}>
          <Image source={{ uri: pickedImg.uri }} style={styles.previewImg} />
          <TouchableOpacity style={styles.removeBtn} onPress={() => setPickedImg(null)}>
            <Text style={styles.removeText}>x</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={styles.inputRow}>
        <TouchableOpacity style={styles.imgBtn} onPress={pickImage} disabled={busy || recording}>
          <Text style={styles.plusText}>+</Text>
        </TouchableOpacity>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder={pickedImg ? 'Image pathi kelunga...' : 'Type pannunga...'}
          placeholderTextColor={C.blue}
          onSubmitEditing={() => sendMessage()}
          returnKeyType="send"
        />
        <TouchableOpacity
          style={[styles.micBtn, recording && styles.micActive]}
          onPress={toggleMic}
          disabled={busy && !recording}
          accessibilityLabel={recording ? 'Stop recording' : 'Start recording'}
        >
          {recording ? <View style={styles.stopIcon} /> : <MicIcon />}
        </TouchableOpacity>
        <TouchableOpacity style={styles.sendBtn} onPress={() => sendMessage()} disabled={busy || recording}>
          <Text style={styles.sendText}>Send</Text>
        </TouchableOpacity>
      </View>

      {/* Side menu */}
      <Modal visible={drawerOpen} transparent animationType="fade" onRequestClose={closeDrawer}>
        <View style={styles.drawerWrap}>
          <View style={styles.drawer}>
            <FlatList
              data={chats}
              keyExtractor={(c: Chat) => c._id}
              ListHeaderComponent={menuHeader}
              ListEmptyComponent={<Text style={styles.emptyText}>Innum chats illa da.</Text>}
              renderItem={({ item }: { item: Chat }) => (
                <View style={[styles.chatRow, item._id === chatId && styles.chatRowActive]}>
                  <TouchableOpacity style={styles.chatMain} onPress={() => openChat(item._id)}>
                    <Text style={styles.optionText} numberOfLines={1}>{item.title}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.todoDelete} onPress={() => confirmDelete(item)}>
                    <Text style={styles.todoDeleteText}>x</Text>
                  </TouchableOpacity>
                </View>
              )}
            />
          </View>
          <Pressable style={styles.drawerOutside} onPress={closeDrawer} />
        </View>
      </Modal>

      {/* Todo list */}
      <Modal visible={todoOpen} transparent animationType="slide" onRequestClose={() => setTodoOpen(false)}>
        <Pressable style={styles.overlay} onPress={() => setTodoOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Text style={styles.sheetTitle}>Un To-do List</Text>
            {todos.length === 0 ? (
              <Text style={styles.emptyText}>
                Edhuvum illa da. Chat la "naalaiku 6 manikku gym pogunum, add pannu" nu sollu.
              </Text>
            ) : (
              <FlatList
                data={todos}
                keyExtractor={(t: Todo) => t._id}
                style={styles.todoList}
                renderItem={({ item }: { item: Todo }) => (
                  <View style={styles.todoRow}>
                    <TouchableOpacity style={styles.todoMain} onPress={() => toggleTodo(item._id)}>
                      <View style={[styles.checkCircle, item.done && styles.checkCircleDone]} />
                      <View style={styles.flex}>
                        <Text style={[styles.todoTitle, item.done && styles.todoDone]}>{item.title}</Text>
                        <Text style={styles.todoDue}>{formatDue(item.dueAt)}</Text>
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => deleteTodo(item._id)} style={styles.todoDelete}>
                      <Text style={styles.todoDeleteText}>Delete</Text>
                    </TouchableOpacity>
                  </View>
                )}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: C.bg, paddingTop: 44 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  headerSpace: { width: 44 },
  title: { flex: 1, color: C.cream, fontSize: 20, fontWeight: '800', textAlign: 'center' },
  menuBtn: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: C.maroon,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  menuLine: { width: 18, height: 2, borderRadius: 1, backgroundColor: C.cream },
  list: { flexGrow: 1, padding: 16, gap: 12 },
  home: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  logo: { width: 300, height: 300 },
  homeTitle: { color: C.cream, fontSize: 20, fontWeight: '800' },
  homeSub: { color: C.blue, fontSize: 14 },
  bubble: { maxWidth: '78%', paddingVertical: 12, paddingHorizontal: 14, borderRadius: 18, gap: 8 },
  aiBubble: { backgroundColor: C.maroon, alignSelf: 'flex-start', borderTopLeftRadius: 6 },
  userBubble: { backgroundColor: C.cream, alignSelf: 'flex-end', borderTopRightRadius: 6 },
  msgText: { color: C.cream, fontSize: 16, lineHeight: 23 },
  userText: { color: C.ink, fontWeight: '600' },
  chatImg: { width: 200, height: 200, borderRadius: 12 },
  statusText: { color: C.blue, fontSize: 13, paddingHorizontal: 20, paddingBottom: 6 },
  previewRow: { flexDirection: 'row', paddingHorizontal: 16, paddingBottom: 6, alignItems: 'flex-start' },
  previewImg: { width: 70, height: 70, borderRadius: 10 },
  removeBtn: {
    marginLeft: -12,
    marginTop: -6,
    backgroundColor: C.cream,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeText: { color: C.ink, fontSize: 12, fontWeight: '800' },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 14,
    padding: 6,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: C.maroon,
    backgroundColor: C.surface,
  },
  imgBtn: {
    backgroundColor: C.maroon,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusText: { color: C.cream, fontSize: 26, lineHeight: 30 },
  input: { flex: 1, color: C.cream, fontSize: 16, paddingVertical: 8, paddingHorizontal: 4 },
  micBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: C.maroon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micActive: { backgroundColor: '#C2415A' },
  micIcon: { alignItems: 'center' },
  micHead: { width: 10, height: 16, borderRadius: 5, backgroundColor: C.cream },
  micArc: {
    width: 18,
    height: 11,
    marginTop: -8,
    borderWidth: 2,
    borderTopWidth: 0,
    borderColor: C.cream,
    borderBottomLeftRadius: 9,
    borderBottomRightRadius: 9,
  },
  micStem: { width: 2, height: 4, backgroundColor: C.cream },
  micBase: { width: 10, height: 2, borderRadius: 1, backgroundColor: C.cream },
  stopIcon: { width: 14, height: 14, borderRadius: 3, backgroundColor: C.cream },
  sendBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    backgroundColor: C.blue,
    justifyContent: 'center',
  },
  sendText: { color: C.ink, fontWeight: '800' },
  drawerWrap: { flex: 1, flexDirection: 'row' },
  drawer: { width: '80%', backgroundColor: C.drawer, paddingTop: 50, paddingHorizontal: 16, paddingBottom: 20 },
  drawerOutside: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)' },
  drawerTitle: { color: C.cream, fontSize: 22, fontWeight: '800', marginBottom: 14 },
  newChatBtn: {
    backgroundColor: C.cream,
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    marginBottom: 8,
  },
  newChatText: { color: C.ink, fontSize: 16, fontWeight: '800' },
  menuRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 12,
  },
  arrow: { color: C.blue, fontSize: 16 },
  dropdown: { backgroundColor: C.surface, borderRadius: 14, padding: 4 },
  divider: { height: 1, backgroundColor: C.maroon, marginVertical: 10 },
  sectionLabel: { color: C.blue, fontSize: 13, fontWeight: '800', paddingHorizontal: 12, marginBottom: 6 },
  chatRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12 },
  chatRowActive: { backgroundColor: C.maroon },
  chatMain: { flex: 1, paddingVertical: 12 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.drawer,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 36,
  },
  sheetTitle: { color: C.cream, fontSize: 18, fontWeight: '800', marginBottom: 12 },
  option: { paddingVertical: 11, paddingHorizontal: 12, borderRadius: 12 },
  optionActive: { backgroundColor: C.maroon },
  optionText: { color: C.cream, fontSize: 16 },
  emptyText: { color: C.blue, fontSize: 15, lineHeight: 22, paddingHorizontal: 12 },
  todoList: { maxHeight: 400 },
  todoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: C.maroon,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  todoMain: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 12 },
  checkCircle: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: C.cream },
  checkCircleDone: { backgroundColor: C.blue, borderColor: C.blue },
  todoTitle: { color: C.cream, fontSize: 16 },
  todoDone: { textDecorationLine: 'line-through', color: C.blue },
  todoDue: { color: C.blue, fontSize: 12, marginTop: 2 },
  todoDelete: { paddingLeft: 10, paddingVertical: 6 },
  todoDeleteText: { color: C.cream, fontSize: 13, fontWeight: '800' },
});