import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { countryName, US_STATES } from '@/constants/countries';
import { useTheme } from '@/hooks/use-theme';
import { WORKS_OPTIONS, type ApplicationFields } from '@/lib/business-application';
import { registerFor } from '@/lib/company-register';

/** What was filled in, as a plain list. */
export function ApplicationSummary({ fields }: { fields: ApplicationFields }) {
  const theme = useTheme();
  const rows: [string, string][] = [
    ['Name people know', fields.trading_name],
    ['Registered name', fields.registered_name],
    ['Type', fields.business_type],
    ...(fields.about ? ([['What you do', fields.about]] as [string, string][]) : []),
    ['Website', fields.website || 'None'],
    [
      'Registered in',
      [US_STATES.find((s) => s.code === fields.us_state)?.name, countryName(fields.country ?? 'GB')]
        .filter(Boolean)
        .join(', '),
    ],
    [registerFor(fields.country ?? 'GB').label, fields.company_number || 'None'],
    [
      'How you work',
      WORKS_OPTIONS.filter((o) => fields.works.includes(o.key))
        .map((o) => o.label)
        .join(' · '),
    ],
  ];
  if (fields.works.includes('goes_to_customers')) rows.push(['Areas', fields.areas.join(', ')]);
  return (
    <View style={[styles.summary, { borderColor: theme.border }]}>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.summaryRow}>
          <ThemedText type="small" themeColor="textSecondary">
            {label}
          </ThemedText>
          <ThemedText type="smallBold">{value}</ThemedText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14, gap: 12 },
  summaryRow: { gap: 1 },
});
