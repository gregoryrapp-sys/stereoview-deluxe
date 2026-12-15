import { toast } from '@/hooks/use-toast';

/** After the Refresh button of a live album: only a failure needs words. */
export function reportDropboxRefresh(ok: boolean) {
  if (ok) return;
  toast({ title: 'Could not check Dropbox', description: 'Please try again in a moment.', variant: 'destructive' });
}
