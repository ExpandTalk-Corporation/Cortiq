import { useState, useEffect, useRef, useCallback, createContext, useContext, ReactNode } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { mayHaveSession } from '@/lib/storedSession';

// Loaded on demand: a visitor to a marketing page without a session never downloads the Supabase client.
const client = async () => (await import('@/integrations/supabase/client')).supabase;

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: any }>;
  signUp: (email: string, password: string) => Promise<{ error: any }>;
  signOut: () => Promise<void>;
  /** Loads the Supabase client and follows the session. Called by every signed-in or sign-in page (App.tsx). */
  start: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const mounted = useRef(false);
  const started = useRef(false);
  const unsubscribe = useRef<(() => void) | null>(null);

  const start = useCallback(() => {
    if (started.current) return;
    started.current = true;
    const apply = (next: Session | null) => {
      if (!mounted.current) return;
      setSession(next);
      setUser(next?.user ?? null);
      setLoading(false);
    };
    client().then((supabase) => {
      if (!mounted.current) {
        started.current = false;
        return;
      }
      // Subscribe first so we don't miss events that fire during getSession
      const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => apply(next));
      unsubscribe.current = () => subscription.unsubscribe();
      return supabase.auth.getSession().then(({ data, error }) => {
        if (error) console.error('Error getting session:', error);
        apply(error ? null : data.session);
      });
    }).catch((error) => {
      // The client file did not load (offline, or a release replaced it): the next page that needs it tries again.
      console.error('Sign-in could not be loaded:', error);
      started.current = false;
      apply(null);
    });
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (mayHaveSession(window.localStorage, window.location.hash)) start();
    else setLoading(false);
    return () => {
      mounted.current = false;
      unsubscribe.current?.();
      unsubscribe.current = null;
      started.current = false;
    };
  }, [start]);

  const signIn = async (email: string, password: string) => {
    // Input validation
    if (!email || !password) {
      return { error: { message: 'Email and password are required' } };
    }
    
    if (email.length > 255 || password.length > 255) {
      return { error: { message: 'Email or password too long' } };
    }

    try {
      const supabase = await client();
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      return { error };
    } catch (error) {
      return { error: { message: 'Authentication failed' } };
    }
  };

  const signUp = async (email: string, password: string) => {
    // Input validation
    if (!email || !password) {
      return { error: { message: 'Email and password are required' } };
    }
    
    if (email.length > 255 || password.length < 6) {
      return { error: { message: 'Invalid email or password too short' } };
    }

    try {
      const redirectUrl = `${window.location.origin}/dashboard`;
      
      const supabase = await client();
      const { error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: redirectUrl
        }
      });
      return { error };
    } catch (error) {
      return { error: { message: 'Registration failed' } };
    }
  };

  const signOut = async () => {
    try {
      const supabase = await client();
      await supabase.auth.signOut();
      // Clear local state immediately
      setSession(null);
      setUser(null);
    } catch (error) {
      console.error('Sign out error:', error);
    }
  };

  const value = {
    user,
    session,
    loading,
    signIn,
    signUp,
    signOut,
    start
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

const SSR_AUTH: AuthContextType = {
  user: null,
  session: null,
  loading: false,
  signIn: async () => ({ error: null }),
  signUp: async () => ({ error: null }),
  signOut: async () => {},
  start: () => {},
};

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  // Safe default during SSR pre-rendering (no AuthProvider in server entry)
  if (context === undefined) return SSR_AUTH;
  return context;
}