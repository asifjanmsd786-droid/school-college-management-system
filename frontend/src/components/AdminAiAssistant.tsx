import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  Send,
  Database,
  ShieldCheck,
  AlertTriangle,
  Users,
  GraduationCap,
  CreditCard,
  Calendar,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  MessageSquare,
  FileText,
  AlertCircle,
  X,
  Phone,
  ArrowRight,
  BookOpen,
} from 'lucide-react';
import { api } from '../services/api';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  toolUsed?: string;
  data?: any;
  disambiguationRequired?: boolean;
  candidates?: any[];
  requiresConfirmation?: boolean;
  pendingAction?: {
    actionType: string;
    title: string;
    description: string;
    payload: any;
    recipientCount?: number;
    previewText?: string;
  };
  auditLogId?: string;
}

export const AdminAiAssistant: React.FC = () => {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: `### 🤖 Shawan School & College Admin AI Assistant\n\nI am your **production-grade administrative assistant**, securely querying **live MongoDB Atlas** school collections.\n\n* **Faculty:** Ask for teacher dossiers or assigned subjects (e.g. *"Give me the complete record of teacher Muhammad Ali"*)\n* **Students:** Look up student profiles, attendance, or fees (e.g. *"Show me Ahmad Khan's complete student profile"*)\n* **Auditing & Alerts:** Filter attendance, check today's absents, or review unpaid fees\n* **Controlled Actions:** Draft fee reminders or prepare verified SMS alerts (with mandatory confirmation)\n\nSelect a quick query below or type your inquiry:`,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      toolUsed: 'systemInit',
    },
  ]);

  const [inputPrompt, setInputPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'audit' | 'categories'>('chat');
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [categories, setCategories] = useState<{ title: string; prompts: string[] }[]>([]);

  // Sensitive Action Confirmation Modal State
  const [pendingConfirmAction, setPendingConfirmAction] = useState<{
    actionType: string;
    title: string;
    description: string;
    payload: any;
    recipientCount?: number;
    previewText?: string;
  } | null>(null);
  const [actionExecuting, setActionExecuting] = useState(false);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  useEffect(() => {
    // Load sample prompts
    api
      .getAdminAiSamplePrompts()
      .then(res => {
        if (res?.categories) {
          setCategories(res.categories);
        }
      })
      .catch(err => console.warn('Failed to load sample prompts', err));
  }, []);

  const loadAuditLogs = async () => {
    setAuditLoading(true);
    try {
      const logs = await api.getAdminAiAuditLogs();
      setAuditLogs(logs || []);
    } catch (err) {
      console.error('Failed to load AI audit logs', err);
    } finally {
      setAuditLoading(false);
    }
  };

  const handleSend = async (queryText?: string) => {
    const textToSend = (queryText || inputPrompt).trim();
    if (!textToSend || loading) return;

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: 'user',
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages(prev => [...prev, userMsg]);
    setInputPrompt('');
    setLoading(true);

    try {
      const result = await api.queryAdminAi(textToSend);

      const botMsg: Message = {
        id: `bot-${Date.now()}`,
        sender: 'assistant',
        text: result.text,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        toolUsed: result.toolUsed,
        data: result.data,
        disambiguationRequired: result.disambiguationRequired,
        candidates: result.candidates,
        requiresConfirmation: result.requiresConfirmation,
        pendingAction: result.pendingAction,
        auditLogId: result.auditLogId,
      };

      setMessages(prev => [...prev, botMsg]);

      // If response requires sensitive confirmation, trigger confirmation dialog
      if (result.requiresConfirmation && result.pendingAction) {
        setPendingConfirmAction(result.pendingAction);
      }
    } catch (err: any) {
      const errorMsg: Message = {
        id: `err-${Date.now()}`,
        sender: 'assistant',
        text: `❌ **Error querying school database:** ${err.message || 'Unable to fetch response from MongoDB Atlas. Please ensure you are logged in with admin credentials.'}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages(prev => [...prev, errorMsg]);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!pendingConfirmAction) return;
    setActionExecuting(true);
    try {
      const res = await api.executeAdminAiAction(
        pendingConfirmAction.actionType,
        pendingConfirmAction.payload,
        true
      );

      setActionSuccessMsg(res.message);
      setPendingConfirmAction(null);

      // Append confirmation message to chat
      const confirmBotMsg: Message = {
        id: `confirmed-${Date.now()}`,
        sender: 'assistant',
        text: `${res.providerConfigured ? '📡' : '⚠️'} **SMS Action Result**\n\n${res.message}\n\n* **Provider:** ${res.provider || 'Not configured'}\n* **Attempted:** ${res.attemptedCount || 0}\n* **Dispatched:** ${res.dispatchedCount || 0}\n* **Failed:** ${res.failedCount || 0}\n* **MongoDB Audit Reference:** \`${res.auditLogId || 'Logged'}\``,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        toolUsed: 'executeConfirmedAction',
      };
      setMessages(prev => [...prev, confirmBotMsg]);
    } catch (err: any) {
      alert(`Action Failed: ${err.message}`);
    } finally {
      setActionExecuting(false);
    }
  };

  const quickPills = [
    { label: 'Muhammad Ali Record', query: 'Give me the complete record of teacher Muhammad Ali.' },
    { label: 'Ahmad Khan Profile', query: "Show me Ahmad Khan's complete student profile." },
    { label: 'Ahmad Khan Attendance', query: "What is Ahmad Khan's attendance?" },
    { label: 'Ahmad Khan Fee Owed', query: 'How much fee does Ahmad Khan owe?' },
    { label: 'Attendance < 75%', query: 'Show students with attendance below 75%.' },
    { label: 'Teachers for Class 9', query: 'Show teachers assigned to Class 9.' },
    { label: 'Class 8 Enrollment', query: 'How many students are enrolled in Class 8?' },
    { label: "Today's Absent", query: "Show today's absent students." },
    { label: 'Unpaid Fees List', query: 'Show students with unpaid fees.' },
    { label: "Ahmad Khan's Parents", query: "Show Ahmad Khan's parents." },
    { label: "Muhammad Ali's Subjects", query: "Show Muhammad Ali's assigned subjects." },
    { label: 'Admitted This Month', query: 'Find students admitted this month.' },
    { label: 'Draft Fee Reminder', query: 'Draft fee reminder for students with unpaid fees.' },
    { label: 'Absent SMS Alert', query: 'Send SMS alert to absent students.' },
  ];

  return (
    <div className="flex flex-col h-[calc(100vh-120px)] bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden shadow-2xl">
      {/* Top Header */}
      <div className="px-6 py-4 bg-neutral-950 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center shadow-lg shadow-emerald-950">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h2 className="text-base font-bold text-white tracking-wide">
                Admin AI Assistant
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                ADMIN-ONLY
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-neutral-800 text-neutral-300 border border-neutral-700 flex items-center gap-1">
                <Database className="w-2.5 h-2.5 text-emerald-400" />
                MongoDB Atlas
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Secure, authorized access to real school records &bull; Paharpur Campus
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center bg-neutral-900 p-1 rounded-lg border border-neutral-800 text-xs">
          <button
            onClick={() => setActiveTab('chat')}
            className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1.5 ${
              activeTab === 'chat'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            AI Chat
          </button>
          <button
            onClick={() => setActiveTab('categories')}
            className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1.5 ${
              activeTab === 'categories'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Query Topics
          </button>
          <button
            onClick={() => {
              setActiveTab('audit');
              loadAuditLogs();
            }}
            className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1.5 ${
              activeTab === 'audit'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Audit Logs
          </button>
        </div>
      </div>

      {/* Main Body */}
      {activeTab === 'chat' && (
        <div className="flex-1 flex flex-col min-h-0 bg-neutral-900/60">
          {/* Quick Suggestion Pills Bar */}
          <div className="px-6 py-2.5 bg-neutral-950/70 border-b border-neutral-800/80 overflow-x-auto no-scrollbar flex items-center space-x-2 shrink-0">
            <span className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider shrink-0 flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-emerald-400" />
              Quick Inquiries:
            </span>
            {quickPills.map((pill, idx) => (
              <button
                key={idx}
                onClick={() => handleSend(pill.query)}
                disabled={loading}
                className="shrink-0 text-xs px-2.5 py-1 rounded-full bg-neutral-800/80 hover:bg-emerald-950/60 text-neutral-300 hover:text-emerald-300 border border-neutral-700/60 hover:border-emerald-600/40 transition-all font-medium disabled:opacity-50"
              >
                {pill.label}
              </button>
            ))}
          </div>

          {/* Messages Scroll Area */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            {messages.map(msg => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div className="flex items-center space-x-2 mb-1 px-1">
                  <span className="text-[10px] font-semibold text-neutral-500">
                    {msg.sender === 'user' ? 'Super Admin' : 'Admin AI Assistant'}
                  </span>
                  <span className="text-[10px] text-neutral-600">{msg.timestamp}</span>
                  {msg.toolUsed && (
                    <span className="text-[9px] px-1.5 py-0.2 rounded bg-neutral-800 text-emerald-400 font-mono border border-neutral-700">
                      Tool: {msg.toolUsed}
                    </span>
                  )}
                  {msg.auditLogId && (
                    <span className="text-[9px] px-1.5 py-0.2 rounded bg-neutral-800 text-neutral-400 font-mono border border-neutral-700">
                      Audit: Logged
                    </span>
                  )}
                </div>

                <div
                  className={`max-w-[85%] rounded-2xl p-4 text-sm leading-relaxed shadow-md ${
                    msg.sender === 'user'
                      ? 'bg-emerald-600 text-white rounded-tr-none'
                      : 'bg-neutral-800/90 text-neutral-200 border border-neutral-700/80 rounded-tl-none'
                  }`}
                >
                  <div className="whitespace-pre-wrap font-sans space-y-2">
                    {msg.text.split('\n').map((line, i) => {
                      if (line.startsWith('### ')) {
                        return (
                          <h4 key={i} className="text-base font-bold text-white mt-2 mb-1 border-b border-neutral-700 pb-1">
                            {line.replace('### ', '')}
                          </h4>
                        );
                      }
                      if (line.startsWith('#### ')) {
                        return (
                          <h5 key={i} className="text-sm font-bold text-emerald-400 mt-2 mb-1">
                            {line.replace('#### ', '')}
                          </h5>
                        );
                      }
                      if (line.startsWith('* ')) {
                        return (
                          <div key={i} className="flex items-start space-x-2 ml-1 text-xs sm:text-sm">
                            <span className="text-emerald-400 font-bold">•</span>
                            <span className="flex-1">{renderFormattedText(line.replace('* ', ''))}</span>
                          </div>
                        );
                      }
                      if (line.startsWith('|') && line.endsWith('|')) {
                        return (
                          <div key={i} className="font-mono text-xs overflow-x-auto py-0.5 text-neutral-300">
                            {line}
                          </div>
                        );
                      }
                      return <p key={i}>{renderFormattedText(line)}</p>;
                    })}
                  </div>

                  {/* Disambiguation Choices (Rule 14) */}
                  {msg.disambiguationRequired && msg.candidates && (
                    <div className="mt-3 p-3 bg-neutral-900/90 border border-amber-500/40 rounded-xl space-y-2">
                      <div className="flex items-center space-x-2 text-amber-400 text-xs font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Multiple Matches Found &bull; Please select candidate:</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                        {msg.candidates.map((cand: any, idx: number) => (
                          <button
                            key={idx}
                            onClick={() =>
                              handleSend(`Show full dossier for ${cand.name} (${cand.class_name || cand.subject || cand.email})`)
                            }
                            className="p-2.5 bg-neutral-800 hover:bg-neutral-700/80 rounded-lg text-left border border-neutral-700 transition flex items-center justify-between group"
                          >
                            <div>
                              <div className="font-semibold text-white text-xs">{cand.name}</div>
                              <div className="text-[11px] text-neutral-400">
                                {cand.class_name ? `Class: ${cand.class_name} | Roll #${cand.roll_no}` : `Subject: ${cand.subject}`}
                              </div>
                            </div>
                            <ArrowRight className="w-3.5 h-3.5 text-neutral-500 group-hover:text-emerald-400 transition" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Action Confirmation Request Button (Rule 11) */}
                  {msg.requiresConfirmation && msg.pendingAction && (
                    <div className="mt-3 p-3 bg-amber-950/40 border border-amber-600/50 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {msg.pendingAction.title}
                        </div>
                        <div className="text-[11px] text-amber-200/80 mt-0.5">
                          {msg.pendingAction.description}
                        </div>
                      </div>
                      <button
                        onClick={() => setPendingConfirmAction(msg.pendingAction!)}
                        className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shadow transition shrink-0"
                      >
                        Review & Confirm
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex items-start space-x-2">
                <div className="w-8 h-8 rounded-full bg-neutral-800 flex items-center justify-center">
                  <Sparkles className="w-4 h-4 text-emerald-400 animate-spin" />
                </div>
                <div className="bg-neutral-800 border border-neutral-700 rounded-2xl rounded-tl-none p-3.5 text-xs text-neutral-300 flex items-center space-x-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                  <span>Querying MongoDB Atlas Mongoose collections...</span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input Bar */}
          <div className="p-4 bg-neutral-950 border-t border-neutral-800">
            <form
              onSubmit={e => {
                e.preventDefault();
                handleSend();
              }}
              className="flex items-center space-x-2"
            >
              <input
                type="text"
                value={inputPrompt}
                onChange={e => setInputPrompt(e.target.value)}
                placeholder="Ask about teachers, student attendance, fees, admissions, or draft reminders..."
                disabled={loading}
                className="flex-1 bg-neutral-900 border border-neutral-700/80 focus:border-emerald-500 rounded-xl px-4 py-3 text-sm text-white placeholder-neutral-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 transition disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={loading || !inputPrompt.trim()}
                className="px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-sm shadow-lg shadow-emerald-950/40 flex items-center space-x-2 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>Ask AI</span>
                <Send className="w-4 h-4" />
              </button>
            </form>
            <div className="flex items-center justify-between text-[11px] text-neutral-500 mt-2 px-1">
              <span>Grounding: 100% Real MongoDB Atlas &bull; Zero Hallucinations</span>
              <span>Backend Auth Enforced &bull; All Queries Logged</span>
            </div>
          </div>
        </div>
      )}

      {/* Query Topics & Examples Tab */}
      {activeTab === 'categories' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
            <div>
              <h3 className="text-base font-bold text-white">Curated Inquiry Categories</h3>
              <p className="text-xs text-neutral-400">
                Click any prompt to execute live against MongoDB Atlas collections.
              </p>
            </div>
            <button
              onClick={() => setActiveTab('chat')}
              className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-white transition"
            >
              Back to Chat
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {categories.map((cat, idx) => (
              <div
                key={idx}
                className="bg-neutral-950 border border-neutral-800 rounded-xl p-4 space-y-3"
              >
                <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  {cat.title}
                </h4>
                <div className="space-y-1.5">
                  {cat.prompts.map((p, pIdx) => (
                    <button
                      key={pIdx}
                      onClick={() => {
                        setActiveTab('chat');
                        handleSend(p);
                      }}
                      className="w-full text-left p-2.5 rounded-lg bg-neutral-900 hover:bg-emerald-950/50 border border-neutral-800 hover:border-emerald-600/40 text-xs text-neutral-300 hover:text-white transition flex items-center justify-between group"
                    >
                      <span className="flex-1 pr-2">{p}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-neutral-500 group-hover:text-emerald-400 transition shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Audit Logs Tab */}
      {activeTab === 'audit' && (
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-400" />
                AI Assistant Governance & Audit Trail
              </h3>
              <p className="text-xs text-neutral-400">
                Rule 12 Compliance: Every query, lookup, and action performed by the AI Assistant is recorded here.
              </p>
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={loadAuditLogs}
                disabled={auditLoading}
                className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-neutral-300 flex items-center gap-1.5 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                Refresh Logs
              </button>
              <button
                onClick={() => setActiveTab('chat')}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition"
              >
                Back to Chat
              </button>
            </div>
          </div>

          {auditLoading ? (
            <div className="p-8 text-center text-neutral-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-emerald-500" />
              Loading audit records from MongoDB...
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="p-8 text-center text-neutral-500 text-xs">
              No AI queries logged in AuditLog collection yet. Ask questions in the chat to generate logs.
            </div>
          ) : (
            <div className="border border-neutral-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs text-neutral-300">
                <thead className="bg-neutral-950 text-neutral-400 uppercase text-[10px] tracking-wider border-b border-neutral-800">
                  <tr>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Admin User</th>
                    <th className="py-3 px-4">Target Type</th>
                    <th className="py-3 px-4">Details</th>
                    <th className="py-3 px-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800 bg-neutral-900/60 font-mono">
                  {auditLogs.map((log, idx) => (
                    <tr key={idx} className="hover:bg-neutral-850">
                      <td className="py-2.5 px-4 font-semibold text-emerald-400">
                        {log.action}
                      </td>
                      <td className="py-2.5 px-4 text-white">
                        {log.user_name} ({log.user_role})
                      </td>
                      <td className="py-2.5 px-4 text-neutral-400">{log.target_type}</td>
                      <td className="py-2.5 px-4 text-neutral-300 font-sans max-w-md truncate">
                        {log.details}
                      </td>
                      <td className="py-2.5 px-4 text-neutral-500">
                        {log.timestamp ? new Date(log.timestamp).toLocaleString() : 'N/A'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sensitive Action Confirmation Modal (Rule 11) */}
      {pendingConfirmAction && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-amber-500/50 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center space-x-3 text-amber-400">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Admin Confirmation Required</h3>
                <p className="text-xs text-amber-400/80">Rule 11: Sensitive Administrative Action</p>
              </div>
            </div>

            <div className="bg-neutral-950 border border-neutral-800 rounded-xl p-4 space-y-2 text-xs text-neutral-300">
              <div className="font-semibold text-white text-sm">{pendingConfirmAction.title}</div>
              <p className="text-neutral-400">{pendingConfirmAction.description}</p>
              {pendingConfirmAction.previewText && (
                <div className="mt-3 p-3 bg-neutral-900 border border-neutral-800 rounded-lg text-emerald-300 font-mono text-xs whitespace-pre-wrap">
                  "{pendingConfirmAction.previewText}"
                </div>
              )}
              {pendingConfirmAction.recipientCount !== undefined && (
                <div className="text-[11px] font-bold text-amber-300 pt-1">
                  Target Recipient Count: {pendingConfirmAction.recipientCount} parent(s)
                </div>
              )}
            </div>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirmAction(null)}
                disabled={actionExecuting}
                className="px-4 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-neutral-300 transition"
              >
                Cancel Action
              </button>
              <button
                type="button"
                onClick={handleConfirmAction}
                disabled={actionExecuting}
                className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shadow-lg shadow-amber-950 flex items-center space-x-2 transition"
              >
                {actionExecuting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Executing & Logging...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Confirm & Execute</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * Text formatter to handle markdown bold **text** and code `code`
 */
function renderFormattedText(text: string): React.ReactNode {
  // Simple regex parser for **bold** and `code`
  const parts = text.split(/(\*\*.*?\*\*|`.*?`)/g);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-bold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={index}
          className="px-1.5 py-0.5 rounded bg-neutral-900 text-emerald-400 font-mono text-xs border border-neutral-700"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}
