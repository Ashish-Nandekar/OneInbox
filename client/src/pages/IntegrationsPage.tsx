import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CalendarDays, CheckCircle2, Mail, MessageCircle, MessagesSquare, Plus, Instagram } from 'lucide-react';
import { Link } from 'react-router-dom';
import { integrationsApi } from '../api/integrations';
import { ConnectedAccount } from '../types';
import { showErrorNotification } from '../utils/notifications';
import TelegramAuthModal from '../components/TelegramAuthModal';

const futureIntegrations = [
  { name: 'Outlook', description: 'Bring Microsoft email conversations into OneInbox.', icon: <Mail size={20} />, color: 'bg-blue-50 text-blue-700' },
  { name: 'WhatsApp', description: 'Manage customer and team chats in one place.', icon: <MessageCircle size={20} />, color: 'bg-green-50 text-green-700' },
  { name: 'Slack', description: 'Keep important team conversations close by.', icon: <MessagesSquare size={20} />, color: 'bg-purple-50 text-purple-700' },
  { name: 'Instagram', description: 'Reply to direct messages from your inbox.', icon: <Instagram size={20} />, color: 'bg-pink-50 text-pink-700' },
  { name: 'Discord', description: 'Follow community conversations and support.', icon: <MessageCircle size={20} />, color: 'bg-indigo-50 text-indigo-700' },
  { name: 'Google Calendar', description: 'Turn conversations into meetings and reminders.', icon: <CalendarDays size={20} />, color: 'bg-amber-50 text-amber-700' },
];

export default function IntegrationsPage() {
  const queryClient = useQueryClient();
  const [isTelegramModalOpen, setTelegramModalOpen] = useState(false);
  const { data: accounts = [], isLoading } = useQuery<ConnectedAccount[]>({
    queryKey: ['accounts'],
    queryFn: integrationsApi.getAccounts,
  });
  const connectedAccounts = accounts.filter((account) => account.status === 'connected');

  const connectGmail = async () => {
    try {
      window.location.href = await integrationsApi.getGmailAuthUrl();
    } catch {
      showErrorNotification('Could not start Gmail connection. Please try again.');
    }
  };

  const handleTelegramSuccess = () => {
    queryClient.invalidateQueries({ queryKey: ['accounts'] });
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };

  return (
    <div className="h-full overflow-y-auto bg-gray-50">
      <div className="mx-auto max-w-5xl space-y-8 p-5 sm:p-8">
        <header>
          <p className="text-sm font-medium text-primary-700">OneInbox connections</p>
          <h1 className="mt-1 text-2xl font-semibold text-gray-900">Integrations</h1>
          <p className="mt-2 max-w-2xl text-sm text-gray-600">Connect the apps you use to bring conversations into one inbox. More services are planned.</p>
        </header>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-gray-900">Available now</h2>
            {!isLoading && <span className="text-xs text-gray-500">{connectedAccounts.length} connected</span>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {([
              { provider: 'gmail', name: 'Gmail', description: 'Read, search, and reply to email conversations.', icon: <Mail size={20} />, color: 'bg-red-50 text-red-700', connect: connectGmail },
              { provider: 'telegram', name: 'Telegram', description: 'Sync your personal Telegram chats and send replies.', icon: <MessageCircle size={20} />, color: 'bg-sky-50 text-sky-700', connect: () => setTelegramModalOpen(true) },
            ] as const).map((integration) => {
              const matches = accounts.filter((account) => account.provider === integration.provider);
              const isConnected = matches.some((account) => account.status === 'connected');
              const hasProblem = matches.some((account) => account.status !== 'connected');
              return (
                <article key={integration.provider} className="flex h-full rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
                  <div className="flex items-start gap-3">
                    <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${integration.color}`}>{integration.icon}</div>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-semibold text-gray-900">{integration.name}</h3>
                        {isConnected && <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700"><CheckCircle2 size={14} /> Connected</span>}
                      </div>
                      <p className="mt-1 text-sm text-gray-600">{integration.description}</p>
                      {hasProblem && <p className="mt-2 text-xs text-amber-700">A connection needs attention. Reconnect to continue syncing.</p>}
                      <div className="mt-auto flex items-center gap-3 pt-4">
                        <button onClick={integration.connect} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium leading-tight text-white hover:bg-primary-700">
                          <Plus size={15} className="shrink-0" /> {isConnected ? 'Add account' : hasProblem ? 'Reconnect' : 'Connect account'}
                        </button>
                        {matches.length > 0 && <Link to="/app/settings" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900">Manage <ArrowUpRight size={14} /></Link>}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900">Coming soon</h2>
              <p className="mt-1 text-sm text-gray-600">These connectors are planned and can’t be connected yet.</p>
            </div>
            <span className="hidden rounded-full bg-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 sm:inline">Future integrations</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {futureIntegrations.map((integration) => (
              <article key={integration.name} className="flex items-start gap-3 rounded-xl border border-gray-200 bg-white p-4">
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${integration.color}`}>{integration.icon}</div>
                <div>
                  <div className="flex items-center gap-2"><h3 className="text-sm font-semibold text-gray-900">{integration.name}</h3><span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-gray-500">Soon</span></div>
                  <p className="mt-1 text-xs leading-5 text-gray-600">{integration.description}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>

      <TelegramAuthModal isOpen={isTelegramModalOpen} onClose={() => setTelegramModalOpen(false)} onSuccess={handleTelegramSuccess} />
    </div>
  );
}
