import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PrivacySettings } from './PrivacySettings';

const settings = (level: 'album' | 'event', isListed: boolean) =>
  render(
    <PrivacySettings
      level={level}
      isPublic
      onIsPublicChange={vi.fn()}
      isListed={isListed}
      onIsListedChange={vi.fn()}
      passwordSet={false}
      onPasswordChange={vi.fn()}
    />,
  );

describe('a Private album', () => {
  it('is warned about: people the event is shared with will not see it', () => {
    settings('album', false);
    expect(screen.getByText(/will not appear in the event's album list/)).toBeInTheDocument();
  });

  it('gives no warning when Public, or for an event', () => {
    settings('album', true);
    expect(screen.queryByText(/will not appear/)).toBeNull();
    settings('event', false);
    expect(screen.queryByText(/will not appear/)).toBeNull();
  });
});
