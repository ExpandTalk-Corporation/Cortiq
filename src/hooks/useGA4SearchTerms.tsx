
import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { ga4ErrorText } from '@/lib/ga4Errors';

interface SearchTerm {
  term: string;
  count: number;
  lastSearched: string;
}

interface GA4SearchTermsProps {
  siteId: string | null;
  dateRange?: { from: Date; to: Date };
}

export function useGA4SearchTerms({ siteId, dateRange }: GA4SearchTermsProps) {
  const [searchTerms, setSearchTerms] = useState<SearchTerm[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (siteId) {
      fetchSearchTerms();
    }
  }, [siteId, dateRange]);

  const fetchSearchTerms = async () => {
    try {
      setLoading(true);
      setError(null);

      // Get date range
      const endDate = dateRange?.to || new Date();
      const startDate = dateRange?.from || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      console.log('🔍 Fetching search terms for site:', siteId);
      console.log('Date range:', startDate.toISOString().split('T')[0], 'to', endDate.toISOString().split('T')[0]);

      // Call GA4 API via Edge Function with just siteId (same pattern as working functions)
      const { data, error: functionError } = await supabase.functions.invoke('ga4-search-terms', {
        body: {
          siteId,
          startDate: startDate.toISOString().split('T')[0],
          endDate: endDate.toISOString().split('T')[0]
        }
      });

      if (functionError) {
        // The function answers with a fixed error code (ga4_permission_denied, ga4_property_not_found, ...).
        throw new Error(await ga4ErrorText(functionError, data, 'Could not fetch GA4 search terms'));
      }

      console.log('GA4 Search Terms data received:', data);

      // Process search terms data
      const processedTerms = data?.searchTerms?.map((term: any) => ({
        term: term.searchTerm || 'Unknown',
        count: parseInt(term.eventCount) || 0,
        lastSearched: term.lastSearched || new Date().toISOString()
      })) || [];

      // Sort by count descending
      processedTerms.sort((a: SearchTerm, b: SearchTerm) => b.count - a.count);

      setSearchTerms(processedTerms);

    } catch (error) {
      console.error('Error fetching GA4 search terms:', error);
      setError(error instanceof Error ? error.message : 'Failed to fetch search terms');
      setSearchTerms([]);
    } finally {
      setLoading(false);
    }
  };

  return {
    searchTerms,
    loading,
    error,
    refetch: fetchSearchTerms
  };
}
