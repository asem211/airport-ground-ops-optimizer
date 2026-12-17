import React, { useRef, useState } from 'react';
import { FileUp, Globe, Loader2, Send, Sparkles, X } from 'lucide-react';
import { validateAirportGraphOnBackend } from '../api/backendClient';
import type { AirportDefinition } from '../core/types';

type AiMode = 'generate' | 'edit' | 'vision' | 'lookup';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: AiMode;
  airportCandidate?: AirportDefinition;
  validGraph?: boolean;
  graphErrors?: string[];
  sources?: { title?: string; url: string }[];
  error?: boolean;
}

interface AiBuilderChatProps {
  currentAirport: AirportDefinition;
  onApplyAirport: (airport: AirportDefinition, summary?: string) => void;
}

export const AiBuilderChat: React.FC<AiBuilderChatProps> = ({
  currentAirport,
  onApplyAirport,
}) => {
  const [mode, setMode] = useState<AiMode>('edit');
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [attachment, setAttachment] = useState<{
    name: string;
    mimeType: string;
    dataBase64: string;
  } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init',
      role: 'assistant',
      text: `Connected to Gemini AI Copilot. Generate a synthetic airport, edit "${currentAirport.iata}", upload an AIP chart (PNG/JPEG/PDF), or look up a real-world airport layout.`,
    },
  ]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setAttachment({
        name: file.name,
        mimeType: file.type || 'image/png',
        dataBase64: base64,
      });
      setMode('vision');
    };
    reader.readAsDataURL(file);
  };

  const sendPrompt = async (overridePrompt?: string, overrideMode?: AiMode) => {
    const text = (overridePrompt ?? prompt).trim();
    const activeMode = overrideMode ?? mode;
    if (!text || loading) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: attachment ? `${text} [Attached: ${attachment.name}]` : text,
      mode: activeMode,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!overridePrompt) setPrompt('');
    setLoading(true);

    try {
      const res = await fetch('/api/ai/builder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          mode: activeMode,
          currentAirport: activeMode === 'edit' ? currentAirport : undefined,
          attachment: attachment
            ? { mimeType: attachment.mimeType, dataBase64: attachment.dataBase64 }
            : undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        reply?: string;
        airport?: AirportDefinition;
        sources?: { title?: string; url: string }[];
      };

      if (!res.ok || data.error || !data.airport) {
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            text: data.error || `Request failed (${res.status}).`,
            error: true,
          },
        ]);
        return;
      }

      const validation = await validateAirportGraphOnBackend(data.airport);
      const assistantMsg: ChatMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: data.reply || 'Airport layout generated.',
        airportCandidate: data.airport,
        validGraph: validation.valid,
        graphErrors: validation.errors,
        sources: data.sources,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      onApplyAirport(data.airport, data.reply);
      setAttachment(null);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Network error reaching AI Builder endpoint.',
          error: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-[560px]">
      {/* Mode selector */}
      <div className="p-2.5 border-b border-[#262B36] space-y-2">
        <div className="grid grid-cols-2 gap-1 bg-[#0F1115] p-1 border border-[#262B36] rounded">
          {(
            [
              ['edit', 'Edit Current'],
              ['generate', 'Text-to-Airport'],
              ['vision', 'Chart Vision'],
              ['lookup', 'Real-Life Lookup'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                mode === id
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Starter presets */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() =>
              void sendPrompt('Add 2 remote Code E stands R5 and R6 on the north apron connected to taxiways', 'edit')
            }
            disabled={loading}
            className="text-[10px] px-2 py-1 rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] hover:text-[#F3F4F6] hover:border-[#3B4252]"
          >
            + Add 2 Remote Stands
          </button>
          <button
            type="button"
            onClick={() =>
              void sendPrompt('Look up EGLL London Heathrow parallel runways 09L/27R & 09R/27L with T2-T5 stands', 'lookup')
            }
            disabled={loading}
            className="text-[10px] px-2 py-1 rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] hover:text-[#F3F4F6] hover:border-[#3B4252]"
          >
            Lookup EGLL Heathrow
          </button>
        </div>
      </div>

      {/* Message stream */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`p-2.5 rounded border ${
              m.role === 'user'
                ? 'bg-[#1D2433] border-[#2D3B55] text-[#F3F4F6] ml-4'
                : m.error
                ? 'bg-[#2B1418] border-[#7F1D1D] text-[#FCA5A5] mr-2'
                : 'bg-[#0F1115] border-[#262B36] text-[#D1D5DB] mr-2'
            }`}
          >
            <div className="flex items-center justify-between text-[10px] text-[#6B7280] mb-1 font-mono">
              <span>{m.role === 'user' ? 'OPERATOR' : 'AEROTURN AI'}</span>
              {m.mode && <span>{m.mode.toUpperCase()}</span>}
            </div>
            <p className="leading-relaxed whitespace-pre-wrap">{m.text}</p>

            {m.airportCandidate && (
              <div className="mt-2 pt-2 border-t border-[#262B36] flex items-center justify-between gap-2">
                <span
                  className={`text-[10px] font-mono ${
                    m.validGraph ? 'text-[#10B981]' : 'text-[#F59E0B]'
                  }`}
                >
                  {m.airportCandidate.iata} · {m.airportCandidate.stands.length} stands ·{' '}
                  {m.validGraph ? 'Valid Graph' : `${m.graphErrors?.length ?? 0} graph warnings`}
                </span>
                <button
                  type="button"
                  onClick={() => onApplyAirport(m.airportCandidate!, m.text)}
                  className="px-2 py-1 text-[10px] font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white"
                >
                  Apply
                </button>
              </div>
            )}

            {m.sources && m.sources.length > 0 && (
              <div className="mt-2 pt-1.5 border-t border-[#262B36] space-y-1">
                <div className="flex items-center gap-1 text-[10px] text-[#9CA3AF]">
                  <Globe className="w-3 h-3" /> Grounded Sources
                </div>
                {m.sources.map((src, i) => (
                  <a
                    key={i}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block text-[10px] text-[#38BDF8] hover:underline truncate"
                  >
                    {src.title || src.url}
                  </a>
                ))}
              </div>
            )}
          </div>
        ))}
        {loading && (
          <div className="p-2.5 rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] flex items-center gap-2 text-xs">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
            <span>Synthesizing connected airfield graph...</span>
          </div>
        )}
      </div>

      {/* Attachment + Input */}
      <div className="p-2.5 border-t border-[#262B36] space-y-2 bg-[#12151C]">
        {attachment && (
          <div className="flex items-center justify-between px-2 py-1 rounded bg-[#0F1115] border border-[#262B36] text-[11px] font-mono text-[#D1D5DB]">
            <span className="truncate">{attachment.name}</span>
            <button
              type="button"
              onClick={() => setAttachment(null)}
              className="text-[#9CA3AF] hover:text-white ml-2"
              aria-label="Remove chart attachment"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1.5">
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
            title="Upload AIP diagram (PNG, JPEG, PDF)"
            className="p-2 rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] hover:text-[#F3F4F6] hover:border-[#3B4252]"
            aria-label="Upload airport chart"
          >
            <FileUp className="w-3.5 h-3.5" />
          </button>

          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendPrompt();
              }
            }}
            placeholder={
              mode === 'lookup'
                ? 'e.g. KORD Chicago O-Hare'
                : mode === 'vision'
                ? 'Transcribe uploaded chart...'
                : 'Describe runways, taxiways, or edits...'
            }
            className="flex-1 bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:outline-none focus:border-[#38BDF8]"
          />

          <button
            type="button"
            onClick={() => void sendPrompt()}
            disabled={loading || !prompt.trim()}
            className="px-2.5 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white inline-flex items-center gap-1 text-xs font-medium"
            aria-label="Send to AI Copilot"
          >
            {mode === 'generate' || mode === 'vision' ? (
              <Sparkles className="w-3.5 h-3.5" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
