import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AudioLines,
  Bot,
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Play,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import {
  AUTONOMOUS_MISSIONS,
  describeAgentStep,
  sanitizeRawPlan,
  type AgentActionStep,
  type AutonomousMission,
} from '../agent/agentActions';
import {
  classifyMicrophoneError,
  detectLocalVoiceControlIntent,
  normalizeVoiceTranscript,
  sanitizeTextForSpeech,
  selectSupportedAudioMimeType,
} from '../utils/agentVoiceCommands';
import type { NavSection } from './Sidebar';

export interface StepExecutionResult {
  status: 'done' | 'auth_required' | 'skipped' | 'error';
  note?: string;
}

interface FloatingAiAgentProps {
  currentSection: NavSection;
  onExecuteStep: (step: AgentActionStep) => Promise<StepExecutionResult>;
}

interface ExecutedStepItem {
  label: string;
  status: 'pending' | 'running' | 'done' | 'auth_required' | 'error';
  note?: string;
}

interface AgentLogEntry {
  id: string;
  prompt: string;
  reply: string;
  steps: ExecutedStepItem[];
  viaVoice?: boolean;
  error?: string;
}

interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string };
    };
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

declare global {
  interface Window {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
    __agentVoiceTest?: {
      injectTranscript: (transcript: string) => Promise<void>;
      getState: () => {
        open: boolean;
        listening: boolean;
        transcribing: boolean;
        speaking: boolean;
        voiceReplyEnabled: boolean;
        handsFree: boolean;
        lastTranscript: string | null;
        lastSpokenText: string | null;
        errorBanner: string | null;
      };
    };
  }
}

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export function FloatingAiAgent({ currentSection, onExecuteStep }: FloatingAiAgentProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [planning, setPlanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [entries, setEntries] = useState<AgentLogEntry[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Voice communication state
  const [listening, setListening] = useState(false);
  const [captureEngine, setCaptureEngine] = useState<'speech' | 'recorder' | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speakingEntryId, setSpeakingEntryId] = useState<string | null>(null);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);

  const runTokenRef = useRef(0);
  const speechTokenRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const onExecuteStepRef = useRef(onExecuteStep);
  const currentSectionRef = useRef<NavSection>(currentSection);

  // Voice refs
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number>(0);
  const recordTimeoutRef = useRef<number | null>(null);
  const handsFreeResumeTimerRef = useRef<number | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);

  const voiceReplyEnabledRef = useRef(voiceReplyEnabled);
  const handsFreeRef = useRef(handsFree);
  const planningRef = useRef(planning);
  const executingRef = useRef(executing);
  const listeningRef = useRef(listening);
  const transcribingRef = useRef(transcribing);
  const speakingRef = useRef(speaking);
  const openRef = useRef(open);
  const errorBannerRef = useRef(errorBanner);
  const lastTranscriptRef = useRef<string | null>(null);
  const lastSpokenTextRef = useRef<string | null>(null);
  const startListeningRef = useRef<(preferRecorder?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    onExecuteStepRef.current = onExecuteStep;
  }, [onExecuteStep]);

  useEffect(() => {
    currentSectionRef.current = currentSection;
  }, [currentSection]);

  useEffect(() => {
    voiceReplyEnabledRef.current = voiceReplyEnabled;
  }, [voiceReplyEnabled]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    planningRef.current = planning;
  }, [planning]);

  useEffect(() => {
    executingRef.current = executing;
  }, [executing]);

  useEffect(() => {
    listeningRef.current = listening;
  }, [listening]);

  useEffect(() => {
    transcribingRef.current = transcribing;
  }, [transcribing]);

  useEffect(() => {
    speakingRef.current = speaking;
  }, [speaking]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    errorBannerRef.current = errorBanner;
  }, [errorBanner]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries, planning, executing, listening, interimTranscript]);

  const clearResumeTimer = useCallback(() => {
    if (handsFreeResumeTimerRef.current !== null) {
      window.clearTimeout(handsFreeResumeTimerRef.current);
      handsFreeResumeTimerRef.current = null;
    }
  }, []);

  const stopAudioMeter = useCallback(() => {
    if (meterRafRef.current) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = 0;
    }
    if (recordTimeoutRef.current !== null) {
      window.clearTimeout(recordTimeoutRef.current);
      recordTimeoutRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const stopMediaTracks = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const stopListening = useCallback(
    (options?: { cancelTranscription?: boolean }) => {
      clearResumeTimer();
      stopAudioMeter();

      if (recognitionRef.current) {
        try {
          if (options?.cancelTranscription) {
            recognitionRef.current.onresult = null;
            recognitionRef.current.onerror = null;
            recognitionRef.current.onend = null;
            recognitionRef.current.abort();
            recognitionRef.current = null;
          } else {
            recognitionRef.current.stop();
          }
        } catch {
          recognitionRef.current = null;
        }
      }

      if (mediaRecorderRef.current) {
        const rec = mediaRecorderRef.current;
        if (options?.cancelTranscription) {
          rec.onstop = null;
          audioChunksRef.current = [];
        }
        try {
          if (rec.state !== 'inactive') {
            rec.stop();
          }
        } catch {
          // Ignore recorder stop error
        }
        if (options?.cancelTranscription) {
          mediaRecorderRef.current = null;
          stopMediaTracks();
        }
      } else {
        stopMediaTracks();
      }

      setListening(false);
      setCaptureEngine(null);
      setInterimTranscript('');
    },
    [clearResumeTimer, stopAudioMeter, stopMediaTracks]
  );

  const stopSpeaking = useCallback(() => {
    speechTokenRef.current += 1;
    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.src = '';
      } catch {
        // Ignore
      }
      activeAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    setSpeaking(false);
    setSpeakingEntryId(null);
  }, []);

  const scheduleHandsFreeResume = useCallback(() => {
    clearResumeTimer();
    if (!handsFreeRef.current || !openRef.current) return;
    handsFreeResumeTimerRef.current = window.setTimeout(() => {
      if (
        handsFreeRef.current &&
        openRef.current &&
        !planningRef.current &&
        !executingRef.current &&
        !speakingRef.current &&
        !listeningRef.current &&
        !transcribingRef.current
      ) {
        void startListeningRef.current();
      }
    }, 520);
  }, [clearResumeTimer]);

  const speakWithBrowserFallback = useCallback(
    (text: string, token: number): Promise<void> => {
      return new Promise((resolve) => {
        if (
          typeof window === 'undefined' ||
          !('speechSynthesis' in window) ||
          typeof SpeechSynthesisUtterance === 'undefined'
        ) {
          resolve();
          return;
        }
        try {
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.rate = 1.04;
          utterance.pitch = 1;
          utterance.onend = () => resolve();
          utterance.onerror = () => resolve();
          if (token !== speechTokenRef.current) {
            resolve();
            return;
          }
          window.speechSynthesis.speak(utterance);
        } catch {
          resolve();
        }
      });
    },
    []
  );

  const speakText = useCallback(
    async (rawText: string, options?: { entryId?: string; force?: boolean }) => {
      const cleaned = sanitizeTextForSpeech(rawText, 380);
      if (!cleaned) return;
      if (!options?.force && !voiceReplyEnabledRef.current) {
        scheduleHandsFreeResume();
        return;
      }

      // Pause active mic capture while the Agent speaks so it doesn't hear itself
      if (listeningRef.current) {
        stopListening({ cancelTranscription: true });
      }

      stopSpeaking();
      const token = speechTokenRef.current;
      lastSpokenTextRef.current = cleaned;
      setSpeaking(true);
      setSpeakingEntryId(options?.entryId ?? null);

      try {
        const result = await api.speakAgentReply({ text: cleaned, voiceName: 'Kore' });
        if (token !== speechTokenRef.current) return;

        await new Promise<void>((resolve, reject) => {
          const audio = new Audio(`data:${result.mimeType};base64,${result.audioBase64}`);
          activeAudioRef.current = audio;
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error('Audio playback failed'));
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise.catch(reject);
          }
        });
      } catch {
        // Fallback to native browser speech synthesis if Gemini TTS is offline or autoplay blocked
        if (token === speechTokenRef.current) {
          await speakWithBrowserFallback(cleaned, token);
        }
      } finally {
        if (token === speechTokenRef.current) {
          activeAudioRef.current = null;
          setSpeaking(false);
          setSpeakingEntryId(null);
          scheduleHandsFreeResume();
        }
      }
    },
    [scheduleHandsFreeResume, speakWithBrowserFallback, stopListening, stopSpeaking]
  );

  const abortExecution = useCallback(() => {
    runTokenRef.current += 1;
    setExecuting(false);
    setPlanning(false);
    stopSpeaking();
  }, [stopSpeaking]);

  const runPlan = useCallback(
    async (
      promptLabel: string,
      reply: string,
      steps?: AgentActionStep[],
      options?: { viaVoice?: boolean }
    ) => {
      runTokenRef.current += 1;
      const token = runTokenRef.current;

      const safeSteps = Array.isArray(steps) ? steps : [];
      const safeReply =
        typeof reply === 'string' && reply.trim().length > 0
          ? reply
          : 'Executing requested command.';

      const entryId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const initialSteps: ExecutedStepItem[] = safeSteps.map((s) => ({
        label: describeAgentStep(s),
        status: 'pending',
      }));

      setEntries((prev) => [
        ...prev.slice(-5),
        {
          id: entryId,
          prompt: promptLabel,
          reply: safeReply,
          steps: initialSteps,
          viaVoice: options?.viaVoice,
        },
      ]);

      // Start speaking the agent's reply immediately (especially for voice commands or when voice replies are enabled)
      const shouldSpeak = Boolean(options?.viaVoice || voiceReplyEnabledRef.current);
      const speechPromise = shouldSpeak
        ? speakText(safeReply, { entryId, force: Boolean(options?.viaVoice && voiceReplyEnabledRef.current) })
        : Promise.resolve();

      if (safeSteps.length === 0) {
        await speechPromise;
        return;
      }

      setExecuting(true);
      try {
        for (let i = 0; i < safeSteps.length; i++) {
          if (token !== runTokenRef.current) break;

          setEntries((prev) =>
            prev.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    steps: (entry.steps ?? []).map((st, idx) =>
                      idx === i ? { ...st, status: 'running' } : st
                    ),
                  }
            )
          );

          let result: StepExecutionResult;
          try {
            result = await onExecuteStepRef.current(safeSteps[i]);
          } catch (err) {
            result = {
              status: 'error',
              note: err instanceof Error ? err.message : 'Step execution failed.',
            };
          }

          if (token !== runTokenRef.current) break;

          setEntries((prev) =>
            prev.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    steps: (entry.steps ?? []).map((st, idx) =>
                      idx === i
                        ? {
                            ...st,
                            status:
                              result.status === 'skipped' ? 'done' : result.status,
                            note: result.note,
                          }
                        : st
                    ),
                  }
            )
          );

          if (safeSteps[i].type !== 'wait' && i < safeSteps.length - 1) {
            await new Promise((r) => setTimeout(r, 260));
          }
        }
      } finally {
        if (token === runTokenRef.current) {
          setExecuting(false);
          await speechPromise;
          if (!shouldSpeak) {
            scheduleHandsFreeResume();
          }
        }
      }
    },
    [scheduleHandsFreeResume, speakText]
  );

  const executePromptCommand = useCallback(
    async (rawPrompt: string, options?: { viaVoice?: boolean }) => {
      const prompt = rawPrompt.trim();
      if (!prompt || planningRef.current || executingRef.current) return;

      setInput('');
      setErrorBanner(null);
      setPlanning(true);
      try {
        const rawPlan = await api.planAgentCommand({
          prompt,
          currentSection: currentSectionRef.current,
        });
        if (!rawPlan || typeof rawPlan !== 'object') {
          throw new Error('AI Command Agent returned an invalid response. Please try again.');
        }
        const plan = sanitizeRawPlan(rawPlan);
        setPlanning(false);
        await runPlan(prompt, plan.reply, plan.steps, options);
      } catch (err) {
        setPlanning(false);
        const message =
          err instanceof Error ? err.message : 'Unable to reach AI Command Agent.';
        setErrorBanner(message);
        if (options?.viaVoice && voiceReplyEnabledRef.current) {
          void speakText(message);
        } else {
          scheduleHandsFreeResume();
        }
      }
    },
    [runPlan, scheduleHandsFreeResume, speakText]
  );

  const handleVoiceTranscript = useCallback(
    async (rawTranscript: string) => {
      const cleaned = normalizeVoiceTranscript(rawTranscript);
      if (!cleaned) {
        scheduleHandsFreeResume();
        return;
      }

      lastTranscriptRef.current = cleaned;
      setInterimTranscript('');

      // Check instant local voice control commands first (zero latency)
      const localIntent = detectLocalVoiceControlIntent(cleaned);
      if (localIntent === 'stop_listening') {
        handsFreeRef.current = false;
        setHandsFree(false);
        stopListening({ cancelTranscription: true });
        if (voiceReplyEnabledRef.current) {
          void speakText('Voice listening paused. Standing by.');
        }
        return;
      }
      if (localIntent === 'abort_execution') {
        abortExecution();
        setErrorBanner(null);
        return;
      }
      if (localIntent === 'mute_voice') {
        voiceReplyEnabledRef.current = false;
        setVoiceReplyEnabled(false);
        stopSpeaking();
        return;
      }
      if (localIntent === 'unmute_voice') {
        voiceReplyEnabledRef.current = true;
        setVoiceReplyEnabled(true);
        void speakText('Voice replies enabled.', { force: true });
        return;
      }
      if (localIntent === 'close_agent') {
        handsFreeRef.current = false;
        setHandsFree(false);
        stopListening({ cancelTranscription: true });
        stopSpeaking();
        openRef.current = false;
        setOpen(false);
        return;
      }

      await executePromptCommand(cleaned, { viaVoice: true });
    },
    [abortExecution, executePromptCommand, scheduleHandsFreeResume, speakText, stopListening, stopSpeaking]
  );

  const startRecorderVoiceCapture = useCallback(async () => {
    const isSecure = typeof window === 'undefined' ? true : window.isSecureContext;
    const hasMedia = Boolean(
      typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function' &&
        typeof MediaRecorder !== 'undefined'
    );

    if (!isSecure || !hasMedia) {
      const diagnosed = classifyMicrophoneError(null, {
        isSecureContext: isSecure,
        hasMediaDevices: hasMedia,
      });
      setErrorBanner(diagnosed.message);
      setHandsFree(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const mimeType = selectSupportedAudioMimeType((m) => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      // Live audio level meter + silence auto-stop after speech
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          let heardVoice = false;
          let silenceStart = 0;

          const tick = () => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== 'recording') {
              return;
            }
            analyser.getByteTimeDomainData(data);
            let sumSq = 0;
            for (let i = 0; i < data.length; i++) {
              const v = (data[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / data.length);
            const normalizedLevel = Math.min(1, rms * 6.5);
            setAudioLevel(normalizedLevel);

            const now = performance.now();
            if (rms > 0.032) {
              heardVoice = true;
              silenceStart = 0;
            } else if (heardVoice) {
              if (!silenceStart) silenceStart = now;
              else if (now - silenceStart > 1650) {
                try {
                  mediaRecorderRef.current?.stop();
                } catch {
                  // Ignore
                }
                return;
              }
            }
            meterRafRef.current = requestAnimationFrame(tick);
          };
          meterRafRef.current = requestAnimationFrame(tick);
        }
      } catch {
        // Proceed without visual level meter
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stopAudioMeter();
        stopMediaTracks();
        mediaRecorderRef.current = null;
        setListening(false);
        setCaptureEngine(null);

        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        if (chunks.length === 0) {
          scheduleHandsFreeResume();
          return;
        }

        const recordedType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: recordedType });
        if (blob.size < 400) {
          scheduleHandsFreeResume();
          return;
        }

        void (async () => {
          setTranscribing(true);
          try {
            const audioBase64 = await blobToBase64(blob);
            const { transcript } = await api.transcribeAgentVoice({
              audioBase64,
              mimeType: recordedType,
            });
            setTranscribing(false);
            if (!transcript) {
              setErrorBanner('Could not catch your voice command. Tap the mic and speak clearly.');
              scheduleHandsFreeResume();
              return;
            }
            await handleVoiceTranscript(transcript);
          } catch (err) {
            setTranscribing(false);
            setErrorBanner(
              err instanceof Error ? err.message : 'Unable to transcribe voice command.'
            );
            setHandsFree(false);
          }
        })();
      };

      setErrorBanner(null);
      setListening(true);
      setCaptureEngine('recorder');
      recorder.start();

      // Cap single recording clip at 12 seconds so transcription stays crisp and fast
      recordTimeoutRef.current = window.setTimeout(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          try {
            mediaRecorderRef.current.stop();
          } catch {
            // Ignore
          }
        }
      }, 12000);
    } catch (err) {
      stopAudioMeter();
      stopMediaTracks();
      const diagnosed = classifyMicrophoneError(err, {
        isSecureContext: isSecure,
        hasMediaDevices: true,
      });
      setErrorBanner(diagnosed.message);
      setHandsFree(false);
    }
  }, [handleVoiceTranscript, scheduleHandsFreeResume, stopAudioMeter, stopMediaTracks]);

  const startListening = useCallback(
    async (preferRecorder = false) => {
      if (planningRef.current || executingRef.current || transcribingRef.current) return;

      clearResumeTimer();
      stopSpeaking();
      stopListening({ cancelTranscription: true });
      setErrorBanner(null);

      const SpeechCtor = preferRecorder ? null : getSpeechRecognitionCtor();
      if (!SpeechCtor) {
        await startRecorderVoiceCapture();
        return;
      }

      try {
        const recognition = new SpeechCtor();
        recognition.lang = 'en-US';
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;
        recognitionRef.current = recognition;

        let capturedFinal = '';
        let handled = false;

        recognition.onstart = () => {
          setListening(true);
          setCaptureEngine('speech');
          setInterimTranscript('');
        };

        recognition.onresult = (ev) => {
          let interim = '';
          let finalChunk = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const seg = ev.results[i][0]?.transcript ?? '';
            if (ev.results[i].isFinal) {
              finalChunk += seg;
            } else {
              interim += seg;
            }
          }
          if (finalChunk.trim()) {
            capturedFinal = `${capturedFinal} ${finalChunk}`.trim();
          }
          setInterimTranscript(capturedFinal || interim);
        };

        recognition.onerror = (ev) => {
          const code = ev.error ?? '';
          if (code === 'aborted') return;

          recognitionRef.current = null;
          setListening(false);
          setCaptureEngine(null);
          setInterimTranscript('');

          // If browser SpeechRecognition service fails (e.g. offline/blocked/iframe), seamlessly switch to Gemini Audio Transcribe
          if (code === 'network' || code === 'service-not-allowed' || code === 'language-not-supported') {
            handled = true;
            void startRecorderVoiceCapture();
            return;
          }

          if (code === 'no-speech') {
            handled = true;
            if (handsFreeRef.current) {
              scheduleHandsFreeResume();
            } else {
              setErrorBanner('No voice detected. Tap the mic and speak your command.');
            }
            return;
          }

          handled = true;
          const diagnosed = classifyMicrophoneError(ev);
          setErrorBanner(diagnosed.message);
          setHandsFree(false);
        };

        recognition.onend = () => {
          recognitionRef.current = null;
          setListening(false);
          setCaptureEngine(null);
          const finalText = capturedFinal.trim();
          setInterimTranscript('');
          if (handled) return;

          if (finalText) {
            void handleVoiceTranscript(finalText);
          } else if (handsFreeRef.current) {
            scheduleHandsFreeResume();
          }
        };

        recognition.start();
      } catch {
        await startRecorderVoiceCapture();
      }
    },
    [
      clearResumeTimer,
      handleVoiceTranscript,
      scheduleHandsFreeResume,
      startRecorderVoiceCapture,
      stopListening,
      stopSpeaking,
    ]
  );

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Clean up all voice & execution resources on unmount
  useEffect(() => {
    return () => {
      runTokenRef.current += 1;
      stopListening({ cancelTranscription: true });
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  // Expose deterministic test hook for Playwright voice verification
  useEffect(() => {
    window.__agentVoiceTest = {
      injectTranscript: async (transcript: string) => {
        setOpen(true);
        await handleVoiceTranscript(transcript);
      },
      getState: () => ({
        open: openRef.current,
        listening: listeningRef.current,
        transcribing: transcribingRef.current,
        speaking: speakingRef.current,
        voiceReplyEnabled: voiceReplyEnabledRef.current,
        handsFree: handsFreeRef.current,
        lastTranscript: lastTranscriptRef.current,
        lastSpokenText: lastSpokenTextRef.current,
        errorBanner: errorBannerRef.current,
      }),
    };
    return () => {
      delete window.__agentVoiceTest;
    };
  }, [handleVoiceTranscript]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await executePromptCommand(input, { viaVoice: false });
  }

  async function handleLaunchMission(mission: AutonomousMission) {
    if (planning || executing) return;
    setErrorBanner(null);
    await runPlan(mission.label, mission.reply, mission.steps, { viaVoice: false });
  }

  function handleMicToggle() {
    if (listening) {
      // Finalize capture cleanly (submits SpeechRecognition final result or transcribes MediaRecorder audio)
      stopListening({ cancelTranscription: false });
      return;
    }
    void startListening();
  }

  function handleToggleHandsFree() {
    if (handsFree) {
      handsFreeRef.current = false;
      setHandsFree(false);
      stopListening({ cancelTranscription: true });
      return;
    }
    handsFreeRef.current = true;
    voiceReplyEnabledRef.current = true;
    setHandsFree(true);
    setVoiceReplyEnabled(true);
    if (!listening && !planning && !executing && !speaking) {
      void startListening();
    }
  }

  const voiceBusy = listening || transcribing || speaking;
  const headerSubtitle = listening
    ? 'Listening for your voice command...'
    : transcribing
      ? 'Transcribing voice with Gemini...'
      : speaking
        ? 'Speaking response aloud...'
        : planning
          ? 'Planning autonomous actions...'
          : executing
            ? 'Autonomously controlling app...'
            : handsFree
              ? 'Hands-free voice mode active'
              : 'Speak or type commands hands-free';

  return (
    <div className="no-print" data-testid="floating-ai-agent">
      {/* Expandable Autopilot Console */}
      <AnimatePresence>
      {open && (
        <motion.section
          key="agent-console"
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.97 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          aria-label="AI Command Autopilot"
          data-testid="agent-panel"
          data-executing={executing ? 'true' : 'false'}
          data-listening={listening ? 'true' : 'false'}
          data-speaking={speaking ? 'true' : 'false'}
          className="fixed bottom-20 left-4 right-4 z-[60] flex max-h-[min(620px,calc(100dvh-6.5rem))] flex-col overflow-hidden rounded-2xl border border-[#CBD3C8] bg-[#FCFDFB] shadow-[0_24px_48px_rgba(12,18,15,0.28)] sm:left-auto sm:right-5 sm:w-[408px]"
        >
          {/* Tactical Armored Header */}
          <div className="tactical-armor-surface flex shrink-0 items-center justify-between gap-2 border-b border-[#24322B] px-3.5 py-3 text-white sm:px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                  listening
                    ? 'border-red-400/40 bg-red-600 text-white'
                    : speaking
                      ? 'border-emerald-400/40 bg-emerald-600 text-white'
                      : 'border-[#D6A34A]/40 bg-[#1F4E3D] text-[#E6BA69]'
                }`}
              >
                {listening ? (
                  <Mic className="h-4 w-4 animate-pulse" aria-hidden="true" />
                ) : speaking ? (
                  <Volume2 className="h-4 w-4 animate-pulse" aria-hidden="true" />
                ) : (
                  <Bot className="h-4 w-4" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="truncate font-display text-sm font-semibold text-white">
                  AI Command Autopilot
                </h2>
                <p
                  className="truncate text-[11px] text-slate-300"
                  data-testid="agent-header-status"
                >
                  {headerSubtitle}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleToggleHandsFree}
                aria-label={
                  handsFree
                    ? 'Turn off hands-free voice mode'
                    : 'Turn on hands-free voice conversation'
                }
                aria-pressed={handsFree}
                title={
                  handsFree
                    ? 'Hands-free voice ON (click to stop)'
                    : 'Hands-free voice conversation'
                }
                data-testid="agent-handsfree-toggle"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                  handsFree
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{handsFree ? 'Voice On' : 'Voice'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (voiceReplyEnabled) {
                    setVoiceReplyEnabled(false);
                    stopSpeaking();
                  } else {
                    setVoiceReplyEnabled(true);
                  }
                }}
                aria-label={
                  voiceReplyEnabled ? 'Mute agent voice replies' : 'Unmute agent voice replies'
                }
                aria-pressed={voiceReplyEnabled}
                title={voiceReplyEnabled ? 'Voice replies ON' : 'Voice replies muted'}
                data-testid="agent-voice-reply-toggle"
                className={`rounded-md p-1.5 transition-colors ${
                  voiceReplyEnabled
                    ? 'text-emerald-300 hover:bg-slate-800 hover:text-white'
                    : 'text-slate-500 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                {voiceReplyEnabled ? (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              {(executing || planning || speaking) && (
                <button
                  type="button"
                  onClick={abortExecution}
                  aria-label="Stop active action or speech"
                  className="inline-flex items-center gap-1 rounded-md bg-red-700 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-800"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  <span>Stop</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setHandsFree(false);
                  stopListening({ cancelTranscription: true });
                  stopSpeaking();
                  setOpen(false);
                }}
                aria-label="Close AI Autopilot panel"
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Pinned Quick Autonomous Missions */}
          <div className="shrink-0 border-b border-[#D8DFD5] bg-[#F7F9F5] px-4 py-3">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#5B6860]">
              Quick Autonomous Missions
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {AUTONOMOUS_MISSIONS.map((mission) => (
                <motion.button
                  key={mission.id}
                  type="button"
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.97 }}
                  disabled={planning || executing}
                  onClick={() => void handleLaunchMission(mission)}
                  className={`flex flex-col items-start rounded-xl border border-[#D4DCD1] bg-white text-left transition-colors hover:border-[#B47B2B] hover:bg-[#FAF7F0] disabled:opacity-50 ${
                    entries.length > 0 ? 'px-2.5 py-2' : 'p-2.5'
                  }`}
                >
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#121A15]">
                    <Play className="h-3 w-3 shrink-0 text-[#1F4E3D]" aria-hidden="true" />
                    <span className="truncate">{mission.label}</span>
                  </span>
                  {entries.length === 0 && (
                    <span className="mt-0.5 line-clamp-2 text-[11px] text-[#5B6860]">
                      {mission.description}
                    </span>
                  )}
                </motion.button>
              ))}
            </div>
          </div>

          {/* Scrollable Live Execution Feed */}
          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-4">
            {errorBanner && (
              <div
                role="alert"
                data-testid="agent-error-banner"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{errorBanner}</span>
              </div>
            )}

            {entries.length === 0 && !planning && !errorBanner && (
              <div className="rounded-xl border border-dashed border-slate-200 bg-white/80 px-3.5 py-3 text-xs text-slate-600">
                <p className="font-semibold text-slate-800">Voice &amp; Text Autopilot Ready</p>
                <p className="mt-1 leading-relaxed text-slate-500">
                  Tap the microphone or enable <span className="font-medium text-slate-700">Voice</span> mode and say commands like &ldquo;Show at-risk trainees&rdquo;, &ldquo;Open Pose Studio for squats&rdquo;, or &ldquo;Who has the highest injury risk?&rdquo;
                </p>
              </div>
            )}

            {/* Execution History */}
            {entries.length > 0 && (
              <div className="space-y-3" data-testid="agent-log">
                {entries.map((entry) => {
                  const isThisSpeaking = speaking && speakingEntryId === entry.id;
                  return (
                    <motion.div
                      key={entry.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2 }}
                      className="space-y-2.5 rounded-xl border border-[#D4DCD1] bg-white p-3.5 shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                          {entry.viaVoice && (
                            <Mic
                              className="h-3.5 w-3.5 shrink-0 text-[#1F4E3D]"
                              aria-label="Voice command"
                            />
                          )}
                          <span>{entry.prompt}</span>
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            if (isThisSpeaking) {
                              stopSpeaking();
                            } else {
                              void speakText(entry.reply, { entryId: entry.id, force: true });
                            }
                          }}
                          aria-label={isThisSpeaking ? 'Stop speaking reply' : 'Speak agent reply aloud'}
                          title={isThisSpeaking ? 'Stop speaking' : 'Play voice reply'}
                          className={`shrink-0 rounded-md p-1 transition-colors ${
                            isThisSpeaking
                              ? 'bg-emerald-50 text-[#1F4E3D]'
                              : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                          }`}
                        >
                          {isThisSpeaking ? (
                            <Square className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600">{entry.reply}</p>

                      {entry.steps.length > 0 && (
                        <ul className="space-y-1.5 border-t border-slate-100 pt-2.5">
                          {entry.steps.map((step, idx) => (
                            <li
                              key={idx}
                              className="flex items-start gap-2 text-[11px] text-slate-700"
                            >
                              {step.status === 'running' ? (
                                <Loader2
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[#1F4E3D]"
                                  aria-hidden="true"
                                />
                              ) : step.status === 'done' ? (
                                <CheckCircle2
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600"
                                  aria-hidden="true"
                                />
                              ) : step.status === 'auth_required' || step.status === 'error' ? (
                                <AlertCircle
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600"
                                  aria-hidden="true"
                                />
                              ) : (
                                <span
                                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="min-w-0 flex-1">
                                <span
                                  className={
                                    step.status === 'running'
                                      ? 'font-semibold text-slate-900'
                                      : ''
                                  }
                                >
                                  {step.label}
                                </span>
                                {step.note && (
                                  <span className="block text-[10px] text-amber-700">
                                    {step.note}
                                  </span>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </motion.div>
                  );
                })}
              </div>
            )}

            {planning && (
              <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1F4E3D]" aria-hidden="true" />
                <span>Generating autonomous action sequence...</span>
              </div>
            )}
            <div ref={scrollEndRef} />
          </div>

          {/* Live Voice Status Strip */}
          {(listening || transcribing || speaking) && (
            <div
              data-testid="agent-voice-status-bar"
              className={`flex items-center justify-between gap-2.5 border-t px-3.5 py-2 text-xs ${
                listening
                  ? 'border-red-200 bg-red-50/90 text-red-900'
                  : speaking
                    ? 'border-emerald-200 bg-emerald-50/90 text-emerald-950'
                    : 'border-slate-200 bg-slate-100 text-slate-800'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {listening ? (
                  <div className="flex h-4 items-end gap-0.5" aria-hidden="true">
                    {[0.45, 0.9, 0.65, 1.0].map((mult, i) => (
                      <span
                        key={i}
                        className="w-0.5 rounded-full bg-red-600 transition-all duration-75"
                        style={{
                          height: `${Math.max(4, Math.round((0.28 + audioLevel * 0.72) * 16 * mult))}px`,
                        }}
                      />
                    ))}
                  </div>
                ) : transcribing ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#1F4E3D]" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 shrink-0 animate-pulse text-[#1F4E3D]" />
                )}

                <span className="truncate font-medium">
                  {listening
                    ? interimTranscript
                      ? `"${interimTranscript}"`
                      : captureEngine === 'recorder'
                        ? 'Listening... tap Send when done'
                        : 'Listening... speak your command'
                    : transcribing
                      ? 'Transcribing voice command...'
                      : 'Agent speaking response...'}
                </span>
              </div>

              {listening ? (
                <button
                  type="button"
                  onClick={handleMicToggle}
                  className="shrink-0 rounded-md bg-red-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-800"
                >
                  {captureEngine === 'recorder' ? 'Send' : 'Done'}
                </button>
              ) : speaking ? (
                <button
                  type="button"
                  onClick={stopSpeaking}
                  className="shrink-0 rounded-md bg-[#1F4E3D] px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-[#193F31]"
                >
                  Skip
                </button>
              ) : null}
            </div>
          )}

          {/* Command Input + Voice Mic Control */}
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
          >
            <button
              type="button"
              onClick={handleMicToggle}
              disabled={planning || executing || transcribing}
              aria-label={listening ? 'Stop voice recording' : 'Speak voice command'}
              aria-pressed={listening}
              title={listening ? 'Stop voice listening' : 'Speak a voice command'}
              data-testid="agent-mic-button"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors disabled:opacity-50 ${
                listening
                  ? 'border-red-600 bg-red-600 text-white hover:bg-red-700'
                  : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-[#1F4E3D] hover:bg-emerald-50 hover:text-[#1F4E3D]'
              }`}
            >
              {listening ? (
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>

            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={planning || executing || transcribing}
              aria-label="Command AI Autopilot"
              placeholder={
                listening
                  ? 'Listening to your voice...'
                  : 'Speak or type a command...'
              }
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1F4E3D] focus:outline-none disabled:bg-slate-50"
            />
            <button
              type="submit"
              disabled={!input.trim() || planning || executing || transcribing}
              aria-label="Run autonomous command"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1F4E3D] text-white transition-colors hover:bg-[#193F31] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </form>
        </motion.section>
      )}
      </AnimatePresence>

      {/* Floating Tactical Trigger Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={open ? 'Close AI Autopilot Agent' : 'Open AI Autopilot Agent'}
        aria-expanded={open}
        data-testid="floating-agent-trigger"
        className="fixed bottom-5 right-5 z-[60] flex h-13 w-13 items-center justify-center rounded-full border border-[#D6A34A]/55 bg-[#14231C] text-[#F5F7F3] shadow-[0_12px_28px_rgba(12,18,15,0.34)] transition-colors hover:border-[#E6BA69] hover:bg-[#1F4E3D] focus:outline-none focus:ring-2 focus:ring-[#B47B2B] focus:ring-offset-2"
      >
        {open ? (
          <X className="h-5 w-5" aria-hidden="true" />
        ) : (
          <Bot className="h-6 w-6 text-[#E6BA69]" aria-hidden="true" />
        )}
        {(executing || planning || voiceBusy || handsFree) && (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 flex h-3.5 w-3.5"
          >
            <span
              className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                listening ? 'bg-red-400' : 'bg-emerald-400'
              }`}
            />
            <span
              className={`relative inline-flex h-3.5 w-3.5 rounded-full border-2 border-white ${
                listening ? 'bg-red-500' : 'bg-emerald-500'
              }`}
            />
          </span>
        )}
      </motion.button>
    </div>
  );
}
