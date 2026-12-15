import { lazy, Suspense, useState } from 'react';
import { Copy, QrCode, Send, Share2, Ticket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ShareQrDialog } from '@/components/ShareLinkField';
import { copyLink } from '@/lib/copyLink';
import type { InviteLevel } from '@/lib/inviteSheet';

// With the QR renderer, only once the invite is opened.
const InviteSheet = lazy(() => import('@/components/InviteSheet'));

interface ShareLinkButtonProps {
  /** Public address of the photographer, event or album page. */
  url: string;
  /** What the link opens, for the menu heading and the invite's instructions. */
  what: InviteLevel;
  /** Its name, the heading of the invite. */
  title: string;
}

/**
 * Share for a whole page (photographer, event or album): the link, its QR
 * code, or an invite with the code and viewing instructions. Single photos are
 * shared as the picture itself from the viewer.
 */
export default function ShareLinkButton({ url, what, title }: ShareLinkButtonProps) {
  const [qrOpen, setQrOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const canSend = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const send = async () => {
    try {
      await navigator.share({ url });
    } catch {
      // Dismissed or unsupported; nothing to report.
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" className="gap-2">
            <Share2 className="h-4 w-4" />
            Share
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Share this {what}</DropdownMenuLabel>
          <DropdownMenuItem className="gap-2" onSelect={() => void copyLink(url)}>
            <Copy className="h-4 w-4" />
            Copy link
          </DropdownMenuItem>
          {canSend && (
            <DropdownMenuItem className="gap-2" onSelect={() => void send()}>
              <Send className="h-4 w-4" />
              Send link...
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className="gap-2" onSelect={() => setQrOpen(true)}>
            <QrCode className="h-4 w-4" />
            QR code
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onSelect={() => setInviteOpen(true)}>
            <Ticket className="h-4 w-4" />
            Invite with instructions
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ShareQrDialog url={url} open={qrOpen} onOpenChange={setQrOpen} />
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="max-h-[95dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Invite</DialogTitle>
            <DialogDescription>A picture with the QR code and viewing instructions, to send or print.</DialogDescription>
          </DialogHeader>
          <Suspense fallback={<div className="aspect-[4/3] w-full animate-pulse rounded-md bg-neutral-200" />}>
            <InviteSheet title={title} url={url} level={what} />
          </Suspense>
        </DialogContent>
      </Dialog>
    </>
  );
}
