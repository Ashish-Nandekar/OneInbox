import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Mail, MessageCircle, RefreshCw, Inbox, Search, X, Filter, Layers, ChevronDown } from 'lucide-react';
import { conversationsApi } from '../api/conversations';
import { useSocketEvent } from '../hooks/useSocket';
import { formatDistanceToNow } from '../utils/date';
import { useState } from 'react';

type FilterType = 'all' | 'gmail' | 'telegram';
type TriageFilter = 'all' | 'attention' | 'unread' | 'followup';
type GroupBy = 'none' | 'provider' | 'account' | 'priority';

function getPriority(conversation: { isPriority: boolean; followUpAt?: string | null }) {
  const followUpAt = conversation.followUpAt ? new Date(conversation.followUpAt).getTime() : null;
  if (followUpAt !== null && followUpAt <= Date.now()) return 'Urgent';
  if (conversation.isPriority) return 'Priority';
  if (followUpAt !== null && followUpAt <= Date.now() + 24 * 60 * 60 * 1000) return 'Soon';
  return 'Normal';
}

function getPreviewText(preview: string | undefined, provider: string): string {
  if (!preview) return 'No messages yet';
  if (provider !== 'gmail' || !/<\/?[a-z][\s\S]*>/i.test(preview)) return preview;
  const text = new DOMParser().parseFromString(preview, 'text/html').body.textContent || '';
  return text.replace(/\s+/g, ' ').trim() || 'Email message';
}

export default function ConversationList() {
  const navigate = useNavigate();
  const { id: selectedId } = useParams();
  const [filter, setFilter] = useState<FilterType>('all');
  const [triageFilter, setTriageFilter] = useState<TriageFilter>('all');
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [searchQuery, setSearchQuery] = useState('');

  const { data: conversations = [], isLoading, refetch } = useQuery({
    queryKey: ['conversations'],
    queryFn: conversationsApi.getConversations,
    refetchInterval: 30000, // Refetch every 30 seconds
    retry: 3,
    retryDelay: 1000,
  });

  // Listen for new messages via Socket.IO
  useSocketEvent('message:new', () => {
    refetch();
  });

  useSocketEvent('conversations:updated', () => {
    refetch();
  });

  useSocketEvent('sync:completed', () => {
    refetch();
  });

  const handleRefresh = () => {
    refetch();
  };

  const handleSelectConversation = (id: string) => {
    navigate(`/app/conversation/${id}`);
  };

  // Filter conversations based on selected filter
  const filteredConversations = conversations.filter((conv) => {
    if (filter === 'all') return true;
    if (filter === 'gmail' && conv.connectedAccount.provider !== 'gmail') return false;
    if (filter === 'telegram' && conv.connectedAccount.provider !== 'telegram') return false;
    return true;
  });

  // Apply search filter
  const searchedConversations = filteredConversations.filter((conv) => {
    if (triageFilter === 'unread' && conv.unreadCount === 0) return false;
    if (triageFilter === 'followup' && !conv.followUpAt) return false;
    if (triageFilter === 'attention' && conv.unreadCount === 0 && getPriority(conv) === 'Normal') return false;
    if (!searchQuery.trim()) return true;
    
    const query = searchQuery.toLowerCase();
    return (
      conv.title.toLowerCase().includes(query) ||
      conv.lastMessagePreview?.toLowerCase().includes(query) ||
      conv.connectedAccount.displayName.toLowerCase().includes(query)
    );
  });

  const groupedConversations = (() => {
    const groups = new Map<string, typeof searchedConversations>();
    const priorityOrder: Record<string, number> = { Urgent: 0, Priority: 1, Soon: 2, Normal: 3 };
    const sorted = [...searchedConversations].sort((a, b) =>
      priorityOrder[getPriority(a)] - priorityOrder[getPriority(b)] ||
      new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
    );
    for (const conversation of sorted) {
      const group = groupBy === 'provider'
        ? conversation.connectedAccount.provider === 'gmail' ? 'Gmail' : 'Telegram'
        : groupBy === 'account'
          ? conversation.connectedAccount.displayName
          : groupBy === 'priority' ? `${getPriority(conversation)} priority` : '';
      const key = groupBy === 'none' ? '' : group;
      groups.set(key, [...(groups.get(key) || []), conversation]);
    }
    return [...groups.entries()];
  })();

  const gmailCount = conversations.filter((c) => c.connectedAccount.provider === 'gmail').length;
  const telegramCount = conversations.filter((c) => c.connectedAccount.provider === 'telegram').length;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <RefreshCw className="animate-spin mx-auto mb-2" size={24} />
          <p className="text-sm text-gray-600">Loading conversations...</p>
        </div>
      </div>
    );
  }

  if (conversations.length === 0) {
    return (
      <div className="flex flex-col h-full">
        <div className="p-4 border-b border-gray-200 bg-white">
          <h2 className="text-base font-semibold text-gray-900">Messages</h2>
        </div>
        <div className="flex-1 flex items-center justify-center p-6 bg-white">
          <div className="text-center max-w-sm">
            <MessageCircle className="mx-auto mb-3 text-gray-400" size={48} />
            <h3 className="text-base font-semibold text-gray-900 mb-1">No conversations yet</h3>
            <p className="text-sm text-gray-600">
              Connect Gmail or Telegram to start receiving messages
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-4 border-b border-gray-200 bg-white">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-base font-semibold text-gray-900">Messages</h2>
          <button
            onClick={handleRefresh}
            className="btn-icon"
            title="Refresh"
          >
            <RefreshCw size={18} />
          </button>
        </div>

        {/* Search Bar */}
        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" size={18} />
          <input
            type="text"
            placeholder="Search conversations..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="input-field pl-10 pr-10"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 transform -translate-y-1/2 btn-icon p-1"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {/* Filter Tabs */}
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-gray-100 p-1">
          <button
            onClick={() => setFilter('all')}
            className={`flex min-w-0 items-center justify-center gap-1 px-1.5 py-2 rounded-md text-xs sm:text-sm font-medium transition-all ${
              filter === 'all'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Inbox size={15} className="shrink-0" />
            <span className="whitespace-nowrap">All</span>
            <span className="text-[10px] text-gray-500 sm:text-xs">{conversations.length}</span>
          </button>

          <button
            onClick={() => setFilter('gmail')}
            className={`flex min-w-0 items-center justify-center gap-1 px-1.5 py-2 rounded-md text-xs sm:text-sm font-medium transition-all ${
              filter === 'gmail'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <Mail size={15} className="shrink-0" />
            <span className="whitespace-nowrap">Gmail</span>
            <span className="text-[10px] text-gray-500 sm:text-xs">{gmailCount}</span>
          </button>

          <button
            onClick={() => setFilter('telegram')}
            className={`flex min-w-0 items-center justify-center gap-1 px-1.5 py-2 rounded-md text-xs sm:text-sm font-medium transition-all ${
              filter === 'telegram'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <MessageCircle size={15} className="shrink-0" />
            <span className="whitespace-nowrap">Telegram</span>
            <span className="text-[10px] text-gray-500 sm:text-xs">{telegramCount}</span>
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="px-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Triage</span>
            <span className="flex min-w-0 items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 text-gray-500 shadow-sm focus-within:border-primary-400 focus-within:ring-2 focus-within:ring-primary-100">
              <Filter size={15} className="shrink-0" aria-hidden="true" />
              <select aria-label="Triage conversations" value={triageFilter} onChange={(event) => setTriageFilter(event.target.value as TriageFilter)} className="min-w-0 flex-1 appearance-none bg-transparent py-2.5 text-xs font-medium text-gray-700 outline-none">
              <option value="all">All</option>
              <option value="attention">Needs attention</option>
              <option value="unread">Unread</option>
              <option value="followup">Follow-ups</option>
              </select>
              <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
            </span>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="px-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Group by</span>
            <span className="flex min-w-0 items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 text-gray-500 shadow-sm focus-within:border-primary-400 focus-within:ring-2 focus-within:ring-primary-100">
              <Layers size={15} className="shrink-0" aria-hidden="true" />
              <select aria-label="Group conversations" value={groupBy} onChange={(event) => setGroupBy(event.target.value as GroupBy)} className="min-w-0 flex-1 appearance-none bg-transparent py-2.5 text-xs font-medium text-gray-700 outline-none">
              <option value="none">No group</option>
              <option value="provider">App</option>
              <option value="account">Account</option>
              <option value="priority">Smart priority</option>
              </select>
              <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
            </span>
          </label>
        </div>
      </div>

      {/* Conversation List */}
      <div className="flex-1 overflow-y-auto">
        {searchedConversations.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full p-6 text-center bg-white">
            <MessageCircle className="mx-auto mb-3 text-gray-400" size={48} />
            <h3 className="text-base font-semibold text-gray-900 mb-1">
              {searchQuery ? 'No matching conversations' : 'No conversations'}
            </h3>
            <p className="text-sm text-gray-600">
              {searchQuery
                ? 'Try a different search term'
                : filter === 'all'
                ? 'Connect Gmail or Telegram to start receiving messages'
                : `No ${filter} conversations yet`}
            </p>
          </div>
        ) : (
          groupedConversations.map(([groupName, groupItems]) => (
            <section key={groupName || 'all'}>
            {groupBy !== 'none' && <h3 className="sticky top-0 z-[1] border-b border-gray-100 bg-gray-50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-gray-600">{groupName} <span className="font-normal">({groupItems.length})</span></h3>}
            {groupItems.map((conversation) => (
          <button
            key={conversation.id}
            onClick={() => handleSelectConversation(conversation.id)}
            className={`w-full p-4 border-b border-gray-200 hover:bg-gray-50 transition-colors text-left ${
              selectedId === conversation.id ? 'bg-primary-50 border-l-4 border-l-primary-600' : ''
            }`}
          >
            <div className="flex items-start space-x-3">
              {/* Provider Icon */}
              <div className={`provider-icon ${conversation.connectedAccount.provider === 'gmail' ? 'provider-icon-gmail' : 'provider-icon-telegram'}`}>
                {conversation.connectedAccount.provider === 'gmail' ? (
                  <Mail size={18} />
                ) : (
                  <MessageCircle size={18} />
                )}
              </div>

              {/* Conversation Info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <h3 className="text-sm font-semibold text-gray-900 truncate">
                    {conversation.title}
                  </h3>
                  <span className="text-xs text-gray-500 ml-2 flex-shrink-0">
                    {formatDistanceToNow(conversation.lastActivityAt)}
                  </span>
                </div>
                
                <p className="text-sm text-gray-600 truncate mb-1">
                  {getPreviewText(conversation.lastMessagePreview, conversation.connectedAccount.provider)}
                </p>

                <div className="flex items-center justify-between">
                  <span className={`provider-badge ${conversation.connectedAccount.provider === 'gmail' ? 'provider-badge-gmail' : 'provider-badge-telegram'}`}>
                    {conversation.connectedAccount.provider === 'gmail' ? 'Gmail' : 'Telegram'}
                  </span>
                  <div className="flex items-center gap-2">
                    {getPriority(conversation) !== 'Normal' && <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${getPriority(conversation) === 'Urgent' ? 'bg-red-100 text-red-700' : getPriority(conversation) === 'Priority' ? 'bg-violet-100 text-violet-700' : 'bg-amber-100 text-amber-800'}`}>{getPriority(conversation)}</span>}
                    {conversation.unreadCount > 0 && <span className="px-2 py-0.5 bg-primary-600 text-white text-xs font-medium rounded-full">{conversation.unreadCount}</span>}
                  </div>
                </div>
              </div>
            </div>
          </button>
        ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}

