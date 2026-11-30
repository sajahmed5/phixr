import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/button';

/** Pick a day and time from now on. Android has no combined picker, so it's one of each. */
export function WhenPicker({ value, onChange }: { value: Date; onChange: (d: Date) => void }) {
  if (Platform.OS !== 'android') {
    return (
      <DateTimePicker
        value={value}
        mode="datetime"
        minimumDate={new Date()}
        onChange={(_e, d) => {
          if (d) onChange(d);
        }}
      />
    );
  }
  const open = (mode: 'date' | 'time') =>
    DateTimePickerAndroid.open({
      value,
      mode,
      is24Hour: true,
      ...(mode === 'date' ? { minimumDate: new Date() } : {}),
      onChange: (e, d) => {
        if (e.type === 'set' && d) onChange(d);
      },
    });
  return (
    <View style={styles.row}>
      <View style={styles.fill}>
        <Button
          title={value.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
          variant="outline"
          onPress={() => open('date')}
        />
      </View>
      <View style={styles.fill}>
        <Button
          title={value.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
          variant="outline"
          onPress={() => open('time')}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', gap: 10 }, fill: { flex: 1 } });
