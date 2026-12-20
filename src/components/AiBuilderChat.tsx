import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  Paperclip,
  Globe,
  Wand2,
  X,
  CheckCircle2,
  ExternalLink,
  AlertCircle,
  Loader2,
  MessageSquare,
  Trash2,
  Sparkles,
} from 'lucide-react';
import { sendGeminiChatRequest, type GeminiChatMode } from '../api/backendClient';
import type { AirportDefinition } from '../core/types';

interface AiBuilderChatProps {
  currentAirport: AirportDefinition;
  onApplyAirport: (airport: AirportDefinition, summary: string) => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: GeminiChatMode;
  model?: string;
  airport?: AirportDefinition | null;
  sources?: { url: string; title: string }[];
  error?: boolean;
  attachmentName?: string;
}

const GEMINI_MODELS = [
  { id: 'gemini-helium', label: 'Gemini Helium (Default)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Fast)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Interactive)' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Deep Reasoning)' },
];

const MODE_OPTIONS: { id: GeminiChatMode; label: string; hint: string }[] = [
  { id: 'chat', label: 'Chat', hint: 'Ask Gemini about layout, gates, taxiways, or ops…' },
  { id: 'edit', label: 'Edit', hint: 'e.g., Add 4 Code-E gates on the east pier with service roads…' },
  { id: 'generate', label: 'Generate', hint: 'e.g., Design a dual-runway hub with central terminal…' },
  { id: 'vision', label: 'Vision', hint: 'Upload an airport chart/PDF and describe what to trace…' },
  { id: 'lookup', label: 'Lookup', hint: 'e.g., Look up EGLL or RJTT real runway layout and build it…' },
];

const QUICK_PROMPTS: { label: string; mode: GeminiChatMode; text: string }[] = [
  {
    label: 'Analyze current layout',
    mode: 'chat',
    text: 'Analyze the active airport layout for taxiway bottlenecks, stand capacity balance, and service road coverage.',
  },
  {
    label: 'Add 2 rapid exits',
    mode: 'edit',
    text: 'Add a high-speed curved rapid-exit taxiway to improve runway occupancy time while keeping all stands connected.',
  },
  {
    label: 'Build dual-runway hub',
    mode: 'generate',
    text: 'Generate a compact dual parallel runway hub with 16 contact gates, 8 remote stands, and a perimeter service road ring.',
  },
  {
    label: 'Lookup real airport',
    mode: 'lookup',
    text: 'Look up LSZH Zurich Airport runways, terminals, and primary taxiway spine and generate a connected layout.',
  },
];

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'welcome',
    role: 'assistant',
    mode: 'chat',
    model: 'gemini-helium',
    text: 'Gemini Airfield Chatbot ready. Chat freely about stand capacity, taxiway routing, and operations, or switch to Edit / Generate / Vision / Lookup to produce a connected layout you can apply straight to the canvas.',
  },
];

export const AiBuilderChat: React.FC<AiBuilderChatProps> = ({
  currentAirport,
  onApplyAirport,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<GeminiChatMode>('chat');
  const [model, setModel] = useState('gemini-helium');
  const [loading, setLoading] = useState(false);
  const [attachment, setAttachment] = useState<{
    name: string;
    mimeType: string;
    dataBase64: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type)) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: 'Unsupported file format. Attach a PNG, JPEG, WEBP image, or PDF airport diagram.',
          error: true,
        },
      ]);
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: 'File exceeds the 6 MB upload limit. Please compress or resize the chart.',
          error: true,
        },
      ]);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setAttachment({ name: file.name, mimeType: file.type, dataBase64: base64 });
      setMode('vision');
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (overrideText?: string, overrideMode?: GeminiChatMode) => {
    const trimmed = (overrideText ?? prompt).trim();
    const activeMode = overrideMode ?? mode;
    if (!trimmed || loading) return;

    const history = messages
      .filter((m) => m.id !== 'welcome' && !m.error)
      .slice(-16)
      .map((m) => ({ role: m.role, text: m.text }));

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      mode: activeMode,
      attachmentName: attachment?.name,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) setPrompt('');
    setLoading(true);

    try {
      const data = await sendGeminiChatRequest({
        prompt: trimmed,
        mode: activeMode,
        model,
        history,
        currentAirport,
        attachment: attachment
          ? { mimeType: attachment.mimeType, dataBase64: attachment.dataBase64 }
          : undefined,
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: data.reply || 'Done.',
          mode: activeMode,
          model: data.model || model,
          airport: data.airport || null,
          sources: data.sources || [],
        },
      ]);
      if (attachment) setAttachment(null);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Unable to reach Gemini backend.',
          error: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleClear = () => {
    setMessages(INITIAL_MESSAGES);
    setAttachment(null);
  };

  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  return (
    <div className="flex flex-col h-full bg-[#161920] text-[#E2E8F0]">
      {/* Header & Model Picker */}
      <div className="px-3 py-2.5 border-b border-[#262B36] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#E2E8F0] truncate">
            Gemini Chatbot
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Gemini model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="bg-[#0F1115] border border-[#262B36] rounded px-1.5 py-1 text-[10px] font-mono text-[#CBD5E1] outline-none focus:border-[#3B82F6]"
          >
            {GEMINI_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleClear}
            title="Clear chat history"
            className="p-1 rounded border border-[#262B36] text-[#64748B] hover:text-[#E2E8F0] hover:border-[#3B82F6] transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Mode Selector */}
      <div className="px-3 py-2 border-b border-[#262B36] shrink-0">
        <div className="grid grid-cols-5 gap-1">
          {MODE_OPTIONS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`py-1 rounded text-[10px] font-semibold uppercase tracking-wider border transition-colors ${
                mode === m.id
                  ? 'bg-[#3B82F6]/20 border-[#3B82F6] text-[#93C5FD]'
                  : 'bg-[#0F1115] border-[#262B36] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Conversation Thread */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5 min-h-0">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`rounded border p-2.5 text-[11px] leading-relaxed ${
              m.role === 'user'
                ? 'bg-[#1D2432] border-[#334155] ml-4'
                : m.error
                  ? 'bg-[#3B181C] border-[#7F1D1D] text-[#FCA5A5] mr-1'
                  : 'bg-[#0F1115] border-[#262B36] mr-1'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wider text-[#64748B] font-mono">
                {m.error && <AlertCircle className="w-3 h-3 text-[#EF4444]" />}
                {m.role === 'user' ? (
                  <MessageSquare className="w-2.5 h-2.5 text-[#93C5FD]" />
                ) : (
                  <Wand2 className="w-2.5 h-2.5 text-[#3B82F6]" />
                )}
                <span>{m.role === 'user' ? 'You' : 'Gemini'}</span>
                {m.mode && <span className="text-[#94A3B8]">· {m.mode}</span>}
              </div>
              {m.model && m.role === 'assistant' && !m.error && (
                <span className="text-[9px] font-mono text-[#64748B]">{m.model}</span>
              )}
            </div>

            {m.attachmentName && (
              <div className="mb-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#161920] border border-[#262B36] text-[10px] font-mono text-[#94A3B8]">
                <Paperclip className="w-2.5 h-2.5" />
                {m.attachmentName}
              </div>
            )}

            <div className="whitespace-pre-wrap text-[#E2E8F0]">{m.text}</div>

            {m.airport && (
              <div className="mt-2 pt-2 border-t border-[#262B36] flex items-center justify-between gap-2">
                <div className="text-[10px] font-mono text-[#94A3B8]">
                  {m.airport.icao || m.airport.iata} · {m.airport.runways.length} RWY ·{' '}
                  {m.airport.stands.length} stands
                </div>
                <button
                  type="button"
                  onClick={() => onApplyAirport(m.airport!, m.text)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#10B981]/20 border border-[#10B981] text-[#6EE7B7] text-[10px] font-semibold hover:bg-[#10B981]/30 transition-colors"
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Apply to Canvas
                </button>
              </div>
            )}

            {m.sources && m.sources.length > 0 && (
              <div className="mt-2 pt-1.5 border-t border-[#262B36] space-y-1">
                <div className="text-[9px] uppercase tracking-wider text-[#64748B] flex items-center gap-1">
                  <Globe className="w-2.5 h-2.5" />
                  Grounded Sources
                </div>
                {m.sources.map((src, i) => (
                  <a
                    key={i}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-[10px] text-[#60A5FA] hover:underline truncate"
                  >
                    <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">{src.title || src.url}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="rounded border border-[#262B36] bg-[#0F1115] p-2.5 mr-4 flex items-center gap-2 text-[11px] text-[#94A3B8]">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3B82F6]" />
            <span>Thinking with {model}…</span>
          </div>
        )}
        <div ref={threadEndRef} />
      </div>

      {/* Quick Starters */}
      <div className="px-3 pb-2 flex flex-wrap gap-1 shrink-0">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q.label}
            type="button"
            disabled={loading}
            onClick={() => handleSubmit(q.text, q.mode)}
            className="text-[9.5px] font-mono px-2 py-0.5 rounded bg-[#0F1115] border border-[#262B36] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#3B82F6] transition-colors disabled:opacity-50"
          >
            {q.label}
          </button>
        ))}
      </div>

      {/* Input Composer */}
      <div className="p-3 border-t border-[#262B36] bg-[#0F1115] shrink-0 space-y-2">
        {attachment && (
          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#161920] border border-[#262B36] text-[10px] font-mono text-[#93C5FD]">
            <span className="truncate">{attachment.name}</span>
            <button
              type="button"
              onClick={() => setAttachment(null)}
              className="text-[#94A3B8] hover:text-[#E2E8F0]"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="flex gap-1.5 items-end">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach airport chart image or PDF"
            className="p-2 rounded border border-[#262B36] bg-[#161920] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#3B82F6] shrink-0"
          >
            <Paperclip className="w-3.5 h-3.5" />
          </button>

          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            rows={2}
            placeholder={activeModeMeta.hint}
            className="flex-1 resize-none rounded border border-[#262B36] bg-[#161920] px-2.5 py-1.5 text-[11px] text-[#E2E8F0] placeholder-[#64748B] focus:border-[#3B82F6] outline-none"
          />

          <button
            type="button"
            onClick={() => handleSubmit()}
            disabled={loading || !prompt.trim()}
            aria-label="Send message to Gemini"
            className="px-2.5 py-2 rounded bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-40 text-white shrink-0"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
};
