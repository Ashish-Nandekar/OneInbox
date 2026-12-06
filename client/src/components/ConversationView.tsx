import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, useRef } from 'react';
import { Send, Mail, MessageCircle, AlertCircle, Trash2, MoreVertical, Paperclip, AlarmClock, X, Sparkles, ListChecks, CircleHelp, RefreshCw, Flag } from 'lucide-react';
import { conversationsApi } from '../api/conversations';
import { useSocketEvent } from '../hooks/useSocket';
import { formatMessageTime } from '../utils/date';
import { showErrorNotification } from '../utils/notifications';
import DOMPurify from 'dompurify';

function getAiBriefErrorMessage(error: unknown): string {
  const requestError = error as {
    code?: string;
    message?: string;
    response?: { data?: { error?: { message?: string } } };
  };
  if (requestError.code === 'ECONNABORTED' || requestError.code === 'ETIMEDOUT') {
    return 'Gemini is taking too long to respond. Check that the Google project for your API key is active, then try again.';
  }
  if (requestError.code === 'ERR_NETWORK') {
    return 'The API server could not be reached. Make sure the backend is running and try again.';
  }
  return requestError.response?.data?.error?.message || requestError.message || 'Could not create the brief. Please try again.';
}

export default function ConversationView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [messageText, setMessageText] = useState('');
  const [showMenu, setShowMenu] = useState(false);
  const [showFollowUpEditor, setShowFollowUpEditor] = useState(false);
  const [followUpInput, setFollowUpInput] = useState('');
  const [followUpNote, setFollowUpNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  const { data: conversation } = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => conversationsApi.getConversation(id!),
    enabled: !!id,
  });

  const { data: messages = [], refetch } = useQuery({
    queryKey: ['messages', id],
    queryFn: () => conversationsApi.getMessages(id!),
    enabled: !!id,
    refetchInterval: 10000, // Refetch every 10 seconds
  });

  useEffect(() => {
    if (conversation?.followUpAt) {
      const date = new Date(conversation.followUpAt);
      date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
      setFollowUpInput(date.toISOString().slice(0, 16));
      setFollowUpNote(conversation.followUpNote || '');
    } else {
      setFollowUpInput('');
      setFollowUpNote('');
    }
  }, [conversation?.followUpAt, conversation?.followUpNote]);

  // Mark as read when conversation is opened
  useEffect(() => {
    if (id) {
      conversationsApi.markAsRead(id).catch(console.error);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    }
  }, [id, queryClient]);

  const sendMutation = useMutation({
    mutationFn: ({ conversationId, content, files }: { conversationId: string; content: string; files: File[] }) =>
      conversationsApi.sendMessage(conversationId, content, files),
    onSuccess: () => {
      setMessageText('');
      setFiles([]);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: (error: any) => {
      const errorMessage = error?.response?.data?.error?.message || 'Failed to send message';
      alert(errorMessage);
    },
  });

  const followUpMutation = useMutation({
    mutationFn: ({ dueAt, note }: { dueAt: string | null; note?: string }) => conversationsApi.setFollowUp(id!, dueAt, note),
    onSuccess: () => {
      setShowFollowUpEditor(false);
      queryClient.invalidateQueries({ queryKey: ['conversation', id] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['follow-ups'] });
    },
  });

  const priorityMutation = useMutation({
    mutationFn: (isPriority: boolean) => conversationsApi.setPriority(id!, isPriority),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversation', id] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: () => showErrorNotification('Could not update priority. Apply the latest database migration and try again.'),
  });

  const aiBriefMutation = useMutation({
    mutationFn: () => conversationsApi.createAiBrief(id!),
    onSuccess: (brief) => setReplyDraft(brief.replyDraft),
  });
  const [showAiBrief, setShowAiBrief] = useState(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [aiPanelTab, setAiPanelTab] = useState<'summary' | 'replies'>('summary');

  useEffect(() => {
    setShowAiBrief(false);
    setReplyDraft('');
    aiBriefMutation.reset();
  }, [id]);

  const deleteMutation = useMutation({
    mutationFn: (conversationId: string) => conversationsApi.deleteConversation(conversationId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      navigate('/app');
    },
  });

  const handleDelete = () => {
    if (id && confirm('Are you sure you want to delete this conversation?')) {
      deleteMutation.mutate(id);
    }
    setShowMenu(false);
  };

  // Listen for new messages via Socket.IO
  useSocketEvent('message:new', (data) => {
    if (data.conversationId === id) {
      refetch();
    }
  });

  useSocketEvent('message:sent', (data) => {
    if (data.conversationId === id) {
      refetch();
    }
  });

  useSocketEvent('message:failed', (data) => {
    if (data.conversationId === id) {
      refetch();
    }
  });

  // Auto-scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    
    if ((!messageText.trim() && files.length === 0) || !id || sendMutation.isPending) {
      return;
    }

    sendMutation.mutate({ conversationId: id, content: messageText.trim(), files });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend(e);
    }
  };

  const addReplyAttachments = (selection: FileList | null) => {
    if (!selection?.length) return;

    const selectedFiles = Array.from(selection);
    const accepted: File[] = [];
    let totalSize = files.reduce((total, file) => total + file.size, 0);

    for (const file of selectedFiles) {
      if (files.length + accepted.length >= 5) {
        showErrorNotification('You can attach up to 5 files.');
        break;
      }
      if (file.size > 10 * 1024 * 1024) {
        showErrorNotification(`${file.name} is larger than 10 MB.`);
        continue;
      }
      if (totalSize + file.size > 20 * 1024 * 1024) {
        showErrorNotification('Attachments must total 20 MB or less.');
        continue;
      }
      accepted.push(file);
      totalSize += file.size;
    }

    if (accepted.length) setFiles((current) => [...current, ...accepted]);
  };

  const sanitizeHTML = (html: string) => {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ['p', 'br', 'b', 'i', 'u', 'strong', 'em', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'span', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
      ALLOWED_ATTR: ['href', 'target', 'rel', 'src', 'alt', 'class', 'style'],
    });
  };

  const isGmailConversation = conversation?.connectedAccount.provider === 'gmail';
  const emailSubject = [...messages].reverse().find((message) => message.metadata?.subject)?.metadata?.subject;

  if (!conversation) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <p className="text-gray-600">Loading conversation...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-white">
      {/* Header */}
      <div className="px-6 py-4 border-b border-gray-200 bg-white">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className={`provider-icon ${conversation.connectedAccount.provider === 'gmail' ? 'provider-icon-gmail' : 'provider-icon-telegram'}`}>
              {conversation.connectedAccount.provider === 'gmail' ? (
                <Mail size={18} />
              ) : (
                <MessageCircle size={18} />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-base font-semibold text-gray-900 truncate" title={isGmailConversation ? (emailSubject || conversation.title) : conversation.title}>
                {isGmailConversation ? (emailSubject || conversation.title) : conversation.title}
              </h2>
              <p className="text-xs text-gray-600">
                {isGmailConversation ? (
                  <span className="truncate">{conversation.title} · {conversation.connectedAccount.displayName}</span>
                ) : (
                  <span className="provider-badge provider-badge-telegram">Telegram</span>
                )}
              </p>
            </div>
          </div>

          {/* Actions Menu */}
          <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setAiPanelTab('summary');
              setShowAiBrief(true);
              if (!aiBriefMutation.data && !aiBriefMutation.isPending) aiBriefMutation.mutate();
            }}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm text-violet-700 hover:bg-violet-50"
            title="Summarize this conversation and suggest next steps"
          >
            <Sparkles size={16} />
            <span className="hidden sm:inline">AI summary</span>
          </button>
          <button
            type="button"
            onClick={() => setShowFollowUpEditor((open) => !open)}
            className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm ${conversation.followUpAt ? 'bg-amber-50 text-amber-800' : 'text-gray-600 hover:bg-gray-100'}`}
          >
            <AlarmClock size={16} />
            <span>{conversation.followUpAt ? `Follow up ${new Date(conversation.followUpAt).toLocaleDateString()}` : 'Follow up'}</span>
          </button>
          <div className="relative">
            <button
              onClick={() => setShowMenu(!showMenu)}
              className="btn-icon"
            >
              <MoreVertical size={20} />
            </button>
            
            {showMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowMenu(false)} />
                <div className="absolute right-0 mt-2 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-20">
                  <button
                    onClick={() => {
                      priorityMutation.mutate(!conversation.isPriority);
                      setShowMenu(false);
                    }}
                    disabled={priorityMutation.isPending}
                    className="flex w-full items-center space-x-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    <Flag size={16} className={conversation.isPriority ? 'fill-amber-400 text-amber-600' : ''} />
                    <span>{conversation.isPriority ? 'Remove priority' : 'Mark as priority'}</span>
                  </button>
                  <button
                    onClick={handleDelete}
                    className="w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center space-x-2"
                  >
                    <Trash2 size={16} />
                    <span>Delete Conversation</span>
                  </button>
                </div>
              </>
            )}
          </div>
          </div>
        </div>
        {showFollowUpEditor && (
          <form
            className="mt-4 p-4 rounded-lg bg-amber-50 border border-amber-200 flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (followUpInput) followUpMutation.mutate({ dueAt: new Date(followUpInput).toISOString(), note: followUpNote });
            }}
          >
            <label className="text-sm text-gray-700 flex flex-col gap-1">
              Remind me
              <input type="datetime-local" required value={followUpInput} onChange={(event) => setFollowUpInput(event.target.value)} className="border border-gray-300 rounded-md px-2 py-1.5 bg-white" />
            </label>
            <label className="text-sm text-gray-700 flex-1 min-w-48 flex flex-col gap-1">
              Note (optional)
              <input maxLength={500} value={followUpNote} onChange={(event) => setFollowUpNote(event.target.value)} placeholder="What are you waiting for?" className="border border-gray-300 rounded-md px-2 py-1.5 bg-white" />
            </label>
            <button disabled={followUpMutation.isPending} className="px-3 py-2 rounded-md bg-amber-600 text-white text-sm hover:bg-amber-700 disabled:opacity-50">Save reminder</button>
            {conversation.followUpAt && <button type="button" disabled={followUpMutation.isPending} onClick={() => followUpMutation.mutate({ dueAt: null })} className="px-3 py-2 rounded-md text-sm text-gray-600 hover:bg-white">Clear</button>}
            {followUpMutation.isError && <p className="w-full text-xs text-red-700">Could not save the reminder. Please try again.</p>}
          </form>
        )}
      </div>

      {/* Messages */}
      <div className={`flex-1 overflow-y-auto ${isGmailConversation ? 'p-3 sm:p-6 space-y-4 bg-slate-50' : 'p-6 space-y-4 bg-gray-50'}`}>
        {messages.length === 0 ? (
          <div className="text-center text-gray-500 mt-8">
            <p className="text-sm">No messages in this conversation yet</p>
          </div>
        ) : (
          messages.map((message) => (
            isGmailConversation ? (
              <article key={message.id} className="w-full min-w-0 rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
                <header className="flex items-start gap-3 px-4 py-4 sm:px-6">
                  <div className="w-10 h-10 shrink-0 rounded-full bg-red-50 text-red-700 flex items-center justify-center font-semibold text-sm">
                    {message.senderName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || <Mail size={16} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-sm text-gray-900">{message.senderName}</span>
                      {message.senderAddress && <span className="text-xs text-gray-500 truncate">&lt;{message.senderAddress}&gt;</span>}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-gray-500">
                      {message.metadata?.to && <span>To: {message.metadata.to}</span>}
                      {message.metadata?.cc && <span>Cc: {message.metadata.cc}</span>}
                    </div>
                  </div>
                  <time className="shrink-0 text-xs text-gray-500" title={new Date(message.timestamp).toLocaleString()}>
                    {formatMessageTime(message.timestamp)}
                  </time>
                </header>
                <div className="gmail-message-body border-t border-gray-100 px-4 py-5 sm:px-6 sm:py-6">
                  {message.content.includes('<') ? (
                    <div dangerouslySetInnerHTML={{ __html: sanitizeHTML(message.content) }} />
                  ) : (
                    <div className="whitespace-pre-wrap">{message.content}</div>
                  )}
                </div>
                {message.metadata?.attachments?.map((attachment, index) => (
                  <div key={`${attachment.filename}-${index}`} className="mx-4 mb-4 sm:mx-6 inline-flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700">
                    <Paperclip size={14} className="shrink-0 text-gray-500" />
                    <span className="truncate">{attachment.filename}</span>
                    <span className="shrink-0 text-gray-400">{(attachment.size / 1024).toFixed(0)} KB</span>
                  </div>
                ))}
                <footer className="flex items-center gap-2 px-4 pb-4 text-xs text-gray-500 sm:px-6">
                  {message.status === 'pending' && <span>Sending…</span>}
                  {message.status === 'failed' && <span className="inline-flex items-center gap-1 text-red-600"><AlertCircle size={13} /> Failed to send</span>}
                </footer>
              </article>
            ) : (
            <div
              key={message.id}
              className={`flex ${message.direction === 'outgoing' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[75%] rounded-lg ${
                  message.direction === 'outgoing'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white text-gray-900 border border-gray-200 shadow-sm'
                }`}
              >
                {message.direction === 'incoming' && (
                  <div className="px-4 pt-3 pb-1 border-b border-gray-100">
                    <div className="text-xs font-semibold text-gray-900">
                      {message.senderName}
                    </div>
                  </div>
                )}
                <div className={`px-4 ${message.direction === 'incoming' ? 'pt-2' : 'pt-3'} pb-2`}>
                  {isGmailConversation && message.content.includes('<') ? (
                    <div 
                      className={`text-sm gmail-content ${message.direction === 'outgoing' ? 'text-white' : 'text-gray-900'}`}
                      dangerouslySetInnerHTML={{ __html: sanitizeHTML(message.content) }} 
                    />
                  ) : (
                    <div className="text-sm whitespace-pre-wrap break-words">
                      {message.content}
                    </div>
                  )}
                </div>
                {message.metadata?.attachments?.map((attachment, index) => (
                  <div key={`${attachment.filename}-${index}`} className={`mx-4 mb-2 px-3 py-2 rounded flex items-center gap-2 text-xs ${message.direction === 'outgoing' ? 'bg-indigo-500 text-white' : 'bg-gray-100 text-gray-700'}`}>
                    <Paperclip size={14} />
                    <span className="truncate">{attachment.filename}</span>
                    <span className="shrink-0 opacity-70">{(attachment.size / 1024).toFixed(0)} KB</span>
                  </div>
                ))}
                <div className="px-4 pb-2">
                  <div
                    className={`text-xs flex items-center space-x-2 ${
                      message.direction === 'outgoing' ? 'text-indigo-100' : 'text-gray-500'
                    }`}
                  >
                    <span>{formatMessageTime(message.timestamp)}</span>
                    {message.status === 'pending' && <span>Sending...</span>}
                    {message.status === 'failed' && (
                      <span className="flex items-center space-x-1 text-red-500">
                        <AlertCircle size={12} />
                        <span>Failed</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
            )
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Composer */}
      <div className="p-4 border-t border-gray-200 bg-white">
        {sendMutation.isError && (
          <div className="mb-3 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
            {(sendMutation.error as any)?.response?.data?.error?.message || 'Failed to send message. Please try again.'}
          </div>
        )}
        <form onSubmit={handleSend} className="overflow-hidden rounded-xl border border-gray-300 bg-white focus-within:border-primary-500 focus-within:ring-2 focus-within:ring-primary-100">
          <textarea
            ref={composerRef}
            value={messageText}
            onChange={(e) => setMessageText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write a reply..."
            rows={3}
            className="block w-full resize-y border-0 px-3 py-3 text-sm text-gray-900 outline-none focus:ring-0"
            disabled={sendMutation.isPending}
          />
          <input
            ref={attachmentInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              addReplyAttachments(event.target.files);
              event.target.value = '';
            }}
          />
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 bg-gray-50 px-2 py-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setAiPanelTab('replies');
                  setShowAiBrief(true);
                  if (!aiBriefMutation.data && !aiBriefMutation.isPending) aiBriefMutation.mutate();
                }}
                disabled={aiBriefMutation.isPending}
                className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-60"
                title="Generate reply suggestions for this conversation"
              >
                <Sparkles size={16} />
                <span>{aiBriefMutation.isPending ? 'Thinking…' : 'Suggest a reply'}</span>
              </button>
              <button type="button" onClick={() => attachmentInputRef.current?.click()} disabled={sendMutation.isPending} title="Attach files (up to 5 files, 10 MB each, 20 MB total)" aria-label="Attach files" className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-200 disabled:opacity-50">
                <Paperclip size={18} />
              </button>
            </div>
            <button
              type="submit"
              disabled={(!messageText.trim() && files.length === 0) || sendMutation.isPending}
              className="btn-primary flex h-9 items-center gap-2 px-4"
            >
              <Send size={16} />
              <span>{sendMutation.isPending ? 'Sending...' : 'Send'}</span>
            </button>
          </div>
        </form>
        {files.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {files.map((file, index) => (
              <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1.5 bg-gray-100 rounded px-2 py-1 text-xs text-gray-700">
                <Paperclip size={12} /> {file.name}
                <button type="button" onClick={() => setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))} aria-label={`Remove ${file.name}`}><X size={13} /></button>
              </span>
            ))}
          </div>
        )}
        <p className="text-xs text-gray-500 mt-2">
          Press Enter to send, Shift+Enter for new line
        </p>
      </div>

      {showAiBrief && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-950/40 p-3 sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowAiBrief(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="ai-brief-title" className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <header className="flex items-center justify-between border-b border-gray-200 px-5 py-4 sm:px-6">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700"><Sparkles size={18} /></div>
                <div>
                  <h2 id="ai-brief-title" className="font-semibold text-gray-900">Conversation brief</h2>
                  <p className="text-xs text-gray-500">Conversation text is sent to Gemini for this brief and reply suggestions.</p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                {aiBriefMutation.data && <button onClick={() => aiBriefMutation.mutate()} disabled={aiBriefMutation.isPending} className="btn-icon" title="Regenerate brief"><RefreshCw size={17} /></button>}
                <button onClick={() => setShowAiBrief(false)} className="btn-icon" aria-label="Close AI brief"><X size={19} /></button>
              </div>
            </header>

            <nav className="flex gap-1 border-b border-gray-100 px-5 pt-2 sm:px-6" aria-label="AI assistant views">
              <button onClick={() => setAiPanelTab('summary')} className={`border-b-2 px-3 py-2 text-sm font-medium ${aiPanelTab === 'summary' ? 'border-violet-600 text-violet-700' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>Summary</button>
              <button onClick={() => setAiPanelTab('replies')} className={`border-b-2 px-3 py-2 text-sm font-medium ${aiPanelTab === 'replies' ? 'border-violet-600 text-violet-700' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>Reply suggestions</button>
            </nav>

            <div className="flex-1 overflow-y-auto p-5 sm:p-6">
              {aiBriefMutation.isPending && (
                <div className="flex min-h-48 flex-col items-center justify-center text-center">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-violet-200 border-t-violet-600" />
                  <p className="mt-4 text-sm font-medium text-gray-800">Gemini is preparing your brief…</p>
                  <p className="mt-1 text-xs text-gray-500">This can take up to a minute for long conversations.</p>
                </div>
              )}
              {aiBriefMutation.isError && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  {getAiBriefErrorMessage(aiBriefMutation.error)}
                  <button onClick={() => aiBriefMutation.mutate()} className="ml-2 font-semibold underline">Retry</button>
                </div>
              )}
              {aiBriefMutation.data && aiPanelTab === 'summary' && (
                <div className="space-y-5">
                  <section className="rounded-xl border border-violet-100 bg-violet-50/70 p-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-violet-800">Summary</h3>
                    <p className="mt-2 text-sm leading-6 text-gray-800">{aiBriefMutation.data.summary}</p>
                  </section>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <BriefList title="Key points" items={aiBriefMutation.data.keyPoints} />
                    <BriefList title="Decisions" items={aiBriefMutation.data.decisions} />
                  </div>

                  <section>
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><ListChecks size={16} className="text-violet-600" /> Action items</h3>
                    {aiBriefMutation.data.actionItems.length ? (
                      <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 px-3">
                        {aiBriefMutation.data.actionItems.map((item, index) => (
                          <li key={`${item.task}-${index}`} className="py-3">
                            <p className="text-sm text-gray-800">{item.task}</p>
                            <p className="mt-1 text-xs text-gray-500">{item.owner} · {item.due}</p>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-2 text-sm text-gray-500">No clear action items found.</p>}
                  </section>

                  <section>
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><CircleHelp size={16} className="text-violet-600" /> Open questions</h3>
                    {aiBriefMutation.data.openQuestions.length ? <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-700">{aiBriefMutation.data.openQuestions.map((question, index) => <li key={`${question}-${index}`}>{question}</li>)}</ul> : <p className="mt-2 text-sm text-gray-500">No open questions found.</p>}
                  </section>

                  {aiBriefMutation.data.suggestedFollowUp && (
                    <section className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-800">Suggested follow-up</h3>
                      <p className="mt-2 text-sm leading-6 text-gray-800">{aiBriefMutation.data.suggestedFollowUp}</p>
                    </section>
                  )}

                  {aiBriefMutation.data.replyDraft && (
                    <section>
                      <label htmlFor="ai-reply-draft" className="text-sm font-semibold text-gray-900">Reply draft <span className="font-normal text-gray-500">(review and edit before sending)</span></label>
                      <textarea id="ai-reply-draft" rows={6} value={replyDraft} onChange={(event) => setReplyDraft(event.target.value)} className="input-field mt-2 resize-y" />
                    </section>
                  )}
                </div>
              )}
              {aiBriefMutation.data && aiPanelTab === 'replies' && (
                <div className="space-y-4">
                  <p className="text-sm text-gray-600">Choose a draft, edit it in the message composer, and review it before sending.</p>
                  {(aiBriefMutation.data.replySuggestions.length
                    ? aiBriefMutation.data.replySuggestions
                    : aiBriefMutation.data.replyDraft ? [{ tone: 'Suggested reply', content: aiBriefMutation.data.replyDraft }] : []
                  ).map((suggestion, index) => (
                    <article key={`${suggestion.tone}-${index}`} className="rounded-xl border border-gray-200 p-4">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <h3 className="text-sm font-semibold capitalize text-gray-900">{suggestion.tone}</h3>
                        <button onClick={() => { setMessageText(suggestion.content); setShowAiBrief(false); requestAnimationFrame(() => composerRef.current?.focus()); }} className="btn-secondary text-xs">Use this reply</button>
                      </div>
                      <p className="whitespace-pre-wrap text-sm leading-6 text-gray-700">{suggestion.content}</p>
                    </article>
                  ))}
                  {!aiBriefMutation.data.replySuggestions.length && !aiBriefMutation.data.replyDraft && (
                    <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-600">This conversation doesn’t appear to need a reply.</p>
                  )}
                </div>
              )}
            </div>

            {aiBriefMutation.data && aiPanelTab === 'summary' && (
              <footer className="flex justify-end gap-2 border-t border-gray-200 px-5 py-4 sm:px-6">
                <button onClick={() => setShowAiBrief(false)} className="btn-secondary">Close</button>
                {replyDraft && <button onClick={() => { setMessageText(replyDraft); setShowAiBrief(false); requestAnimationFrame(() => composerRef.current?.focus()); }} className="btn-primary">Use reply draft</button>}
              </footer>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function BriefList({ title, items }: { title: string; items: string[] }) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
      {items.length ? <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-700">{items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul> : <p className="mt-2 text-sm text-gray-500">None found.</p>}
    </section>
  );
}

