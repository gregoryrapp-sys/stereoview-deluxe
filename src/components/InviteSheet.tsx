import { useEffect, useRef, useState } from 'react';
import { Download, Printer, Send } from 'lucide-react';
import { QRCodeCanvas } from 'qrcode.react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { deviceKind } from '@/lib/device';
import { drawInviteSheet, INVITE_HEIGHT, INVITE_WIDTH, type InviteLevel } from '@/lib/inviteSheet';

interface InviteSheetProps {
  title: string;
  url: string;
  level: InviteLevel;
}

/** Prints the sheet alone, filling a landscape page, without leaving this one. */
function printImage(src: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  const style = doc.createElement('style');
  style.textContent =
    '@page{size:landscape;margin:10mm}html,body{margin:0;height:100%}img{display:block;margin:auto;max-width:100%;max-height:100vh}';
  doc.head.appendChild(style);
  const image = doc.createElement('img');
  image.onload = () => {
    win.focus();
    win.print();
  };
  win.onafterprint = () => window.setTimeout(() => frame.remove(), 0);
  image.src = src;
  doc.body.appendChild(image);
}

/**
 * The QR invite: preview, then send, save or print. Loaded only when opened
 * (the QR renderer is not in the main bundle).
 */
export default function InviteSheet({ title, url, level }: InviteSheetProps) {
  const qrRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Made ahead of the tap: share sheets refuse to open after a long wait.
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    const qr = qrRef.current?.querySelector('canvas');
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!qr || !canvas || !ctx) return;
    let cancelled = false;
    setFile(null);
    drawInviteSheet(ctx, { title, url, level, qr });
    const name = new URL(url).pathname.split('/').filter(Boolean).join('-') || 'page';
    canvas.toBlob((blob) => {
      if (blob && !cancelled) setFile(new File([blob], `${name}-invite.png`, { type: 'image/png' }));
    }, 'image/png');
    return () => {
      cancelled = true;
    };
  }, [title, url, level]);

  const canSend = !!file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

  const send = async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], text: `${title}\n${url}` });
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        toast({ title: 'Could not open sharing', description: 'Download the picture and send it instead.' });
      }
    }
  };

  const withObjectUrl = (action: (src: string) => void) => {
    if (!file) return;
    const src = URL.createObjectURL(file);
    action(src);
    // Long enough for the download to start, or a print dialog to be answered.
    window.setTimeout(() => URL.revokeObjectURL(src), 60_000);
  };

  const download = () =>
    withObjectUrl((src) => {
      const link = document.createElement('a');
      link.href = src;
      link.download = file?.name ?? 'invite.png';
      link.click();
    });

  return (
    <>
      <div ref={qrRef} className="hidden">
        <QRCodeCanvas value={url} size={1600} level="M" includeMargin />
      </div>
      <canvas
        ref={canvasRef}
        width={INVITE_WIDTH}
        height={INVITE_HEIGHT}
        role="img"
        aria-label={`Invite for ${title}: QR code, viewing instructions and link`}
        className="w-full rounded-md"
      />
      <div className="flex flex-wrap gap-2">
        {canSend && (
          <Button type="button" className="gap-2" onClick={() => void send()}>
            <Send className="h-4 w-4" />
            Send
          </Button>
        )}
        <Button type="button" variant="secondary" className="gap-2" onClick={download} disabled={!file}>
          <Download className="h-4 w-4" />
          Download
        </Button>
        {/* Phones print from their own share sheet. */}
        {deviceKind() === 'desktop' && (
          <Button type="button" variant="secondary" className="gap-2" onClick={() => withObjectUrl(printImage)} disabled={!file}>
            <Printer className="h-4 w-4" />
            Print
          </Button>
        )}
      </div>
    </>
  );
}
