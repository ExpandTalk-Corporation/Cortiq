// Customer value tab (value `user-ltv`). Conversions in the global date range from conversion_events
// (get_customer_value) × an average customer value the owner enters here (sites.avg_customer_value).
// The value is an estimate from the entered number, never revenue. The old user-lifetime-value Edge
// Function read user_identities, which has no writer; the tab no longer calls it.
import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Target, Users, Coins } from 'lucide-react';
import { useCustomerValue, useCustomerValueSite, useSaveCustomerValue } from '@/hooks/useCustomerValue';
import { useAcquisitionReadiness } from '@/hooks/useAcquisitionReadiness';
import { isAggregateOnly } from '../setup/acquisitionSteps';
import { AggregateOnlyNotice } from '../setup/AggregateOnlyNotice';
import {
  CURRENCIES, estimateValue, formatMoney, isCurrencyCode, parseAmountInput, valuePerGoal,
  type CustomerValueSetting,
} from '@/lib/customerValue';

interface UserLTVTabProps {
  selectedSiteId: string | null;
  onNavigate?: (tab: string) => void;
}

function AverageValueSetting({ siteId, setting }: { siteId: string; setting: CustomerValueSetting }) {
  const { toast } = useToast();
  const save = useSaveCustomerValue(siteId);
  const [amount, setAmount] = useState(setting.amount == null ? '' : String(setting.amount));
  const [currency, setCurrency] = useState(setting.currency ?? 'SEK');

  useEffect(() => {
    setAmount(setting.amount == null ? '' : String(setting.amount));
    setCurrency(setting.currency ?? 'SEK');
  }, [setting.amount, setting.currency]);

  const parsed = parseAmountInput(amount);
  const invalid = parsed === undefined;
  const unchanged = parsed === setting.amount && (parsed == null || currency === setting.currency);
  const currencies: string[] = [...CURRENCIES];
  if (setting.currency && !currencies.includes(setting.currency)) currencies.push(setting.currency);

  const onSave = () => {
    if (invalid || !isCurrencyCode(currency)) return;
    save.mutate({ amount: parsed, currency }, {
      onSuccess: () => toast({ title: parsed == null ? 'Average customer value cleared' : 'Average customer value saved' }),
      onError: (e) => toast({ title: 'Could not save', description: e instanceof Error ? e.message : String(e), variant: 'destructive' }),
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Average customer value</CardTitle>
        <CardDescription>
          What one converting customer is worth to you on average. Optional; used only for the estimate below.
          Leave empty and save to clear it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => { e.preventDefault(); onSave(); }}
        >
          <div className="space-y-1">
            <Label htmlFor="avg-customer-value">Amount</Label>
            <Input
              id="avg-customer-value"
              inputMode="decimal"
              placeholder="e.g. 5000"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-40"
              aria-invalid={invalid}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="avg-customer-value-currency">Currency</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id="avg-customer-value-currency" className="w-28"><SelectValue /></SelectTrigger>
              <SelectContent>
                {currencies.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={invalid || unchanged || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </form>
        {invalid && <p className="mt-2 text-xs text-destructive">Enter a positive number with at most two decimals.</p>}
      </CardContent>
    </Card>
  );
}

export const UserLTVTab = ({ selectedSiteId, onNavigate }: UserLTVTabProps) => {
  const siteId = selectedSiteId ?? '';
  const site = useCustomerValueSite(siteId);
  const value = useCustomerValue(siteId);
  const { data: readiness } = useAcquisitionReadiness(selectedSiteId ?? undefined);

  if (!selectedSiteId) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Customer value</CardTitle>
          <CardDescription>Select a site to see its conversions and estimated value.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const header = (
    <div>
      <h2 className="text-2xl font-bold">Customer value</h2>
      <p className="text-muted-foreground">
        Conversions in the selected period and an estimated value based on the average customer value you enter.
      </p>
    </div>
  );

  if (site.isLoading || value.isLoading) {
    return (
      <div className="space-y-4">
        {header}
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (site.error || value.error) {
    const e = site.error ?? value.error;
    return (
      <div className="space-y-6">
        {header}
        <Card><CardContent className="py-6 text-sm text-destructive">
          Could not load conversions: {e instanceof Error ? e.message : String(e)}
        </CardContent></Card>
      </div>
    );
  }

  const setting = site.data?.setting ?? { amount: null, currency: null };
  const goals = site.data?.goals ?? [];
  const data = value.data;

  if (goals.length === 0) {
    return (
      <div className="space-y-6">
        {header}
        <Card className="border-dashed">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Target className="h-4 w-4 text-muted-foreground" />
              No conversion goals yet
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>This tab counts conversions per goal. Add a goal, such as a form submission or a thank-you page, to start counting.</p>
            {onNavigate && (
              <Button variant="outline" size="sm" onClick={() => onNavigate('conversion-goals')}>
                Open Conversion Goals
              </Button>
            )}
          </CardContent>
        </Card>
        <AverageValueSetting siteId={siteId} setting={setting} />
      </div>
    );
  }

  if (!data?.conversions && isAggregateOnly(readiness)) {
    return (
      <div className="space-y-6">
        {header}
        <AggregateOnlyNotice needs="conversions recorded per visit" onNavigate={onNavigate} />
        <AverageValueSetting siteId={siteId} setting={setting} />
      </div>
    );
  }

  const conversions = data?.conversions ?? 0;
  const estimated = estimateValue(
    { conversions, valuedConversions: data?.valued_conversions ?? 0, ownValueSum: data?.own_value_sum ?? 0 },
    setting.amount,
  );
  const rows = data ? valuePerGoal(data, goals, setting.amount) : [];
  const currency = setting.currency;
  const money = (n: number | null) => (n == null ? '—' : formatMoney(n, currency));
  const ownValues = (data?.valued_conversions ?? 0) > 0;

  return (
    <div className="space-y-6">
      {header}

      <AverageValueSetting siteId={siteId} setting={setting} />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Conversions</CardTitle>
            <Target className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{conversions.toLocaleString('en-US')}</div>
            <p className="text-xs text-muted-foreground">Each goal counts once per visit.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Converting visits</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{(data?.converting_sessions ?? 0).toLocaleString('en-US')}</div>
            <p className="text-xs text-muted-foreground">
              Visits with at least one conversion. CortIQ keeps no visitor ID across visits, so a returning customer counts again.
              {(data?.without_session ?? 0) > 0 && ` ${data!.without_session} conversion(s) are not linked to a visit.`}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              Estimated value <Badge variant="outline" className="font-normal">Estimate</Badge>
            </CardTitle>
            <Coins className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{money(estimated)}</div>
            <p className="text-xs text-muted-foreground">
              {estimated == null
                ? 'Enter an average customer value above to see an estimate.'
                : ownValues
                  ? 'Conversions × your average customer value; conversions that carry their own value use that value instead.'
                  : 'Conversions × your average customer value. Not revenue.'}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Conversions per goal</CardTitle>
          <CardDescription>
            Estimated value per goal uses the same rule. Events that match no current goal are listed below the goals.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {conversions === 0 ? (
            <p className="text-sm text-muted-foreground">No conversions in the selected period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Goal</TableHead>
                  <TableHead className="text-right">Conversions</TableHead>
                  <TableHead className="text-right">Estimated value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.key}>
                    <TableCell>
                      {r.label}
                      {!r.isGoal && <span className="ml-2 text-xs text-muted-foreground">(not a current goal)</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.conversions.toLocaleString('en-US')}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.conversions === 0 ? '—' : money(r.estimatedValue)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
