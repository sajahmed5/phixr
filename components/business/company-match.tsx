import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { companyProblem, companyStatusLabel, type CompanyLookup } from '@/lib/company-lookup';

/** Under the company number: what Companies House says, and whether that's them. */
export function CompanyMatch({
  checking,
  answer,
  confirmed,
  onYes,
  onNo,
}: {
  checking: boolean;
  answer: CompanyLookup | null;
  confirmed: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const theme = useTheme();
  if (checking) {
    return (
      <View style={styles.line} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={theme.textSecondary} />
        <ThemedText type="small" themeColor="textSecondary">
          Checking with Companies House…
        </ThemedText>
      </View>
    );
  }
  if (!answer) return null;
  if (answer.status === 'unavailable') {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        Couldn’t check that just now. You can carry on, and our team will check it.
      </ThemedText>
    );
  }
  const problem = companyProblem(answer);
  if (problem || answer.status !== 'found') {
    return (
      <ThemedText type="small" style={{ color: theme.danger }} accessibilityLiveRegion="polite">
        {problem}
      </ThemedText>
    );
  }
  const active = answer.company_status === 'active';
  return (
    <View style={[styles.card, { borderColor: confirmed ? theme.border : BRAND.accent }]}>
      <ThemedText type="small" themeColor="textSecondary">
        Companies House says
      </ThemedText>
      <ThemedText type="smallBold">{answer.name}</ThemedText>
      {answer.address ? (
        <ThemedText type="small" themeColor="textSecondary">
          {answer.address}
        </ThemedText>
      ) : null}
      <View style={styles.line}>
        <Ionicons
          name={active ? 'checkmark-circle' : 'alert-circle'}
          size={16}
          color={active ? theme.success : theme.danger}
        />
        <ThemedText type="small" style={{ color: active ? theme.success : theme.danger }}>
          {companyStatusLabel(answer.company_status)}
        </ThemedText>
      </View>
      {confirmed ? (
        <ThemedText type="small" themeColor="textSecondary">
          You said this is you.
        </ThemedText>
      ) : (
        <View style={styles.buttons}>
          <Button title="Yes, that’s us" onPress={onYes} style={styles.button} />
          <Button title="No" variant="secondary" onPress={onNo} style={styles.button} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1.5, borderRadius: 14, padding: 14, gap: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 6 },
  button: { flex: 1 },
});
