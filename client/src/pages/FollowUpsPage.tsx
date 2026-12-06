import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, ArrowRight, Check } from 'lucide-react';
import { Link } from 'react-router-dom';
import { conversationsApi } from '../api/conversations';
import { Conversation } from '../types';

export default function FollowUpsPage() {
  const queryClient = useQueryClient();
  const { data: followUps = [], isLoading } = useQuery({
    queryKey: ['follow-ups'],
    queryFn: conversationsApi.getFollowUps,
  });
  const clearMutation = useMutation({
    mutationFn: (conversationId: string) => conversationsApi.setFollowUp(conversationId, null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['follow-ups'] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  const now = Date.now();
  const overdue = followUps.filter((item) => item.followUpAt && new Date(item.followUpAt).getTime() <= now);
  const upcoming = followUps.filter((item) => item.followUpAt && new Date(item.followUpAt).getTime() > now);

  return (
    <div className="h-full overflow-y-auto bg-gray-50 p-6 md:p-8">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center"><AlarmClock size={20} /></div>
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Follow-ups</h1>
            <p className="text-sm text-gray-500">Keep track of conversations that need another touch.</p>
          </div>
        </div>

        {isLoading ? <p className="mt-8 text-sm text-gray-500">Loading reminders…</p> : followUps.length === 0 ? (
          <div className="mt-8 rounded-xl border border-dashed border-gray-300 bg-white p-10 text-center">
            <AlarmClock className="mx-auto text-gray-300" size={32} />
            <h2 className="mt-3 font-medium text-gray-800">Nothing waiting on you</h2>
            <p className="mt-1 text-sm text-gray-500">Open a conversation and set a follow-up reminder when you’re waiting for a reply.</p>
          </div>
        ) : (
          <div className="mt-8 space-y-8">
            {([['Needs attention', overdue], ['Coming up', upcoming]] as const).map(([heading, items]) => items.length > 0 && (
              <section key={heading}>
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">{heading}</h2>
                <div className="space-y-3">
                  {items.map((item) => <FollowUpCard key={item.id} item={item} onClear={() => clearMutation.mutate(item.id)} clearing={clearMutation.isPending} />)}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FollowUpCard({ item, onClear, clearing }: { item: Conversation; onClear: () => void; clearing: boolean }) {
  const due = item.followUpAt ? new Date(item.followUpAt) : new Date();
  const isOverdue = due.getTime() <= Date.now();
  return (
    <div className="rounded-xl bg-white border border-gray-200 p-4 flex items-center gap-4 shadow-sm">
      <div className={`w-9 h-9 shrink-0 rounded-full flex items-center justify-center ${isOverdue ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-700'}`}><AlarmClock size={17} /></div>
      <div className="min-w-0 flex-1">
        <Link to={`/app/conversation/${item.id}`} className="font-medium text-gray-900 hover:text-primary-700 truncate block">{item.title}</Link>
        <p className={`text-xs mt-1 ${isOverdue ? 'text-red-600' : 'text-gray-500'}`}>
          {item.connectedAccount.provider === 'gmail' ? 'Gmail' : 'Telegram'} · {due.toLocaleString()}
        </p>
        {item.followUpNote && <p className="text-sm text-gray-600 mt-2">{item.followUpNote}</p>}
      </div>
      <button onClick={onClear} disabled={clearing} className="shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50" title="Mark as handled">
        <Check size={15} /><span className="hidden sm:inline">Done</span>
      </button>
      <Link to={`/app/conversation/${item.id}`} aria-label="Open conversation" className="text-gray-400 hover:text-gray-700"><ArrowRight size={18} /></Link>
    </div>
  );
}
