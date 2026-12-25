import { Link, useLocation } from 'react-router-dom';
import { LogIn, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';

interface AccountButtonProps {
  /** Return false to stay signed in, e.g. while there are unsaved edits. */
  beforeSignOut?: () => boolean;
}

/**
 * Sign in or Sign out, the same on every page. Signing in comes back to the
 * page it started from; pages that need an account send signed-out people home.
 */
export function AccountButton({ beforeSignOut }: AccountButtonProps) {
  const { isAuthenticated, isLoading, logout } = useAuth();
  const location = useLocation();

  if (isLoading) return null;

  if (!isAuthenticated) {
    return (
      <Button asChild variant="secondary" className="gap-2">
        <Link to="/login" state={{ from: location.pathname }}>
          <LogIn className="h-4 w-4" />
          Sign in
        </Link>
      </Button>
    );
  }

  return (
    <Button
      variant="secondary"
      className="gap-2"
      onClick={() => {
        if (beforeSignOut && !beforeSignOut()) return;
        void logout();
      }}
    >
      <LogOut className="h-4 w-4" />
      Sign out
    </Button>
  );
}
