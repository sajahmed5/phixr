import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, View } from 'react-native';

import { ApplicationStatusView } from '@/components/business/application-status';
import { ApplicationSummary } from '@/components/business/application-summary';
import { CompanyMatch } from '@/components/business/company-match';
import { ProofPanel } from '@/components/proof/proof-panel';
import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { PickField } from '@/components/ui/pick-field';
import { Reveal } from '@/components/ui/reveal';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { COUNTRIES, US_STATES } from '@/constants/countries';
import { useTheme } from '@/hooks/use-theme';
import {
  applicationError,
  cleanCompanyNumber,
  companyNumberOk,
  getMyApplication,
  MAX_AREA_LENGTH,
  MAX_AREAS,
  saveApplication,
  submitApplication,
  updateApproved,
  websiteOk,
  MAX_ABOUT,
  WORKS_OPTIONS,
  type ApplicationFields,
  type BusinessApplication,
  type Works,
} from '@/lib/business-application';
import { useAuth } from '@/lib/auth-context';
import { companyProblem, sameCompanyName, useCompanyLookup } from '@/lib/company-lookup';
import { registerFor } from '@/lib/company-register';
import { findAreas } from '@/lib/location';
import { useTeamNews } from '@/lib/use-team-news';
import { useAndroidBack } from '@/lib/use-android-back';

/**
 * The business application: about your business → how you work → areas you cover (only
 * if you go to customers) → check and send, then its status. Each Continue saves, so
 * leaving part-way loses nothing. Used at sign-up and from Settings.
 */

type Step = 'company' | 'works' | 'areas' | 'proof' | 'review';

const TYPE_IDEAS = ['Restaurant or café', 'Shop', 'Care', 'Health & beauty', 'Trades', 'Events'];

const EMPTY: ApplicationFields = {
  trading_name: '',
  registered_name: '',
  business_type: '',
  about: '',
  website: '',
  country: 'GB',
  us_state: null,
  company_number: '',
  works: [],
  areas: [],
};

const pick = (a: BusinessApplication): ApplicationFields => ({
  trading_name: a.trading_name,
  registered_name: a.registered_name,
  business_type: a.business_type,
  about: a.about ?? '',
  website: a.website,
  country: a.country ?? 'GB',
  us_state: a.us_state ?? null,
  company_number: a.company_number,
  works: a.works,
  areas: a.areas,
});

export function ApplicationFlow({
  onExit,
  exitLabel,
  onBack = onExit,
  atSignup = false,
}: {
  /** Leave the flow: finished, or put off for later. */
  onExit: () => void;
  exitLabel: string;
  /** Back from the first step, if that's not the same as leaving. */
  onBack?: () => void;
  atSignup?: boolean;
}) {
  const theme = useTheme();
  const [app, setApp] = useState<BusinessApplication | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step | null>(null);
  const { profile } = useAuth();
  const [form, setForm] = useState<ApplicationFields>(() => ({
    ...EMPTY,
    country: profile?.country ?? 'GB',
    us_state: profile?.us_state ?? null,
  }));
  const [area, setArea] = useState('');
  // Towns matching what's typed in Areas, so a typo becomes a real place.
  const [areaHints, setAreaHints] = useState<{ q: string; names: string[] }>({ q: '', names: [] });
  // A live video is needed before it can be sent (Saj, 3 December).
  const [hasVideo, setHasVideo] = useState(false);
  // The company number they've said is theirs.
  const [ours, setOurs] = useState('');
  // The legal name we filled in for that number, and what was there before.
  const [filled, setFilled] = useState<{ name: string; before: string } | null>(null);
  // Only a number they've just typed scrolls its answer into sight, not one already saved.
  const [typedNumber, setTypedNumber] = useState(false);
  const inNumber = useRef(false);
  const country = form.country ?? 'GB';
  const register = registerFor(country);
  const company = useCompanyLookup(step === 'company' && country === 'GB' ? form.company_number : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getMyApplication()
      .then((a) => {
        if (!alive) return;
        setApp(a);
        if (a) {
          setForm(pick(a));
          setOurs(a.company_number);
        }
        // A new or half-finished application opens on the form; one that's been sent
        // (or decided) opens on its status.
        // One that was sent before opens on its status, so its messages can be read.
        setStep(!a || (a.status === 'draft' && !a.submitted_at) ? 'company' : null);
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setLoadError(applicationError(e));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  // A decision while its status is open shows straight away.
  useTeamNews(() => {
    if (step !== null) return;
    getMyApplication()
      .then((a) => a && setApp(a))
      .catch(() => {});
  });

  const goes = form.works.includes('goes_to_customers');
  // An approved company can change how it works, its areas and website; not who it is.
  const approved = app?.status === 'approved';
  const steps: Step[] = approved
    ? goes
      ? ['works', 'areas']
      : ['works']
    : goes
      ? ['company', 'works', 'areas', 'proof', 'review']
      : ['company', 'works', 'proof', 'review'];
  const at = step ?? 'company';
  const index = Math.max(0, steps.indexOf(at));

  const back = () => {
    setError(null);
    if (index > 0) setStep(steps[index - 1]);
    else if (app && (app.status !== 'draft' || app.submitted_at)) setStep(null);
    else onBack();
  };

  // Android's back button moves back a step (only while this screen is in front).
  const focused = useIsFocused();
  useAndroidBack(focused && step !== null && index > 0, back);

  // Suggest towns as they type an area. Only the newest answer counts.
  const typedArea = area.trim();
  useEffect(() => {
    if (at !== 'areas' || typedArea.length < 3) return;
    let alive = true;
    const t = setTimeout(() => {
      findAreas(typedArea)
        .then((found) => {
          if (!alive) return;
          const names = [...new Set(found.map((a) => a.name.split(',')[0].trim()).filter(Boolean))].slice(0, 5);
          setAreaHints({ q: typedArea, names });
        })
        .catch(() => {});
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [at, typedArea]);
  const hints =
    at === 'areas' && areaHints.q === typedArea
      ? areaHints.names.filter((n) => !form.areas.some((a) => a.toLowerCase() === n.toLowerCase()))
      : [];

  if (loading || loadError) {
    return (
      <AuthScreen title="Your business" onBack={onBack}>
        {loadError ? (
          <>
            <FormMessage tone="error">{loadError}</FormMessage>
            <Button
              title="Try again"
              onPress={() => {
                setLoadError(null);
                setLoading(true);
                setAttempt((n) => n + 1);
              }}
            />
            <Button title={exitLabel} variant="secondary" onPress={onExit} />
          </>
        ) : (
          <ActivityIndicator color={theme.textSecondary} />
        )}
      </AuthScreen>
    );
  }

  if (step === null && app) {
    return (
      <ApplicationStatusView
        application={app}
        onEdit={() => {
          setError(null);
          if (app) {
            setForm(pick(app));
            setOurs(app.company_number);
          }
          setStep(app.status === 'approved' ? 'works' : 'company');
        }}
        onExit={onExit}
        atSignup={atSignup}
      />
    );
  }

  const set = (patch: Partial<ApplicationFields>) => {
    setError(null);
    setForm((f) => ({ ...f, ...patch }));
  };

  /** A different number isn't confirmed, and a name filled in for the old one goes. */
  const setNumber = (v: string) => {
    if (cleanCompanyNumber(v) === cleanCompanyNumber(form.company_number)) {
      set({ company_number: v });
      return;
    }
    const undo = filled && form.registered_name === filled.name ? { registered_name: filled.before } : {};
    setOurs('');
    setFilled(null);
    set({ company_number: v, ...undo });
  };

  // What's showing under the number, so each new answer scrolls into sight.
  const numberNews = !typedNumber
    ? null
    : company.checking
      ? 'checking'
      : company.answer
        ? `${cleanCompanyNumber(form.company_number)} ${company.answer.status}`
        : null;

  const problem = (): string | null => {
    if (at === 'company') {
      if (!form.trading_name.trim()) return 'Add the name people know you by.';
      if (!form.registered_name.trim()) return 'Add your registered name.';
      if (!form.business_type.trim()) return 'Say what kind of business you are.';
      if (!form.about?.trim()) return 'Say what you do.';
      if (!websiteOk(form.website)) return 'Check the website address.';
      if (country === 'US' && !form.us_state) return 'Choose the state it’s registered in.';
      if (!companyNumberOk(form.company_number, country)) {
        return country === 'GB'
          ? 'Check the company number. It’s usually 8 letters and numbers.'
          : `Check the ${register.label}.`;
      }
      const said = company.answer;
      if (said) {
        const wrong = companyProblem(said);
        if (wrong) return wrong;
        if (said.status === 'found' && ours !== cleanCompanyNumber(form.company_number)) {
          return 'Say whether that’s your company first.';
        }
      }
    }
    if (at === 'works' && form.works.length === 0) return 'Choose at least one.';
    if (at === 'works' && approved && !websiteOk(form.website)) return 'Check the website address.';
    if (at === 'proof' && !hasVideo) return 'Record your live video first.';
    if (at === 'areas') {
      const n = areasWith(form.areas, area).length;
      if (n === 0) return 'Add at least one area.';
      if (n > MAX_AREAS) return `You can add up to ${MAX_AREAS} areas.`;
    }
    return null;
  };

  /** The fields as they'll be saved. Areas only count for a business that goes to customers. */
  const toSave = (): ApplicationFields => ({
    ...form,
    company_number: cleanCompanyNumber(form.company_number),
    areas: goes ? areasWith(form.areas, at === 'areas' ? area : '') : [],
  });

  const next = async () => {
    if (busy) return;
    const p = problem();
    if (p) {
      setError(p);
      return;
    }
    // Pressed before Companies House answered: wait, so a wrong number isn't waved through.
    if (at === 'company' && company.checking) {
      setError('Still checking your company number. Try again in a moment.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (approved) {
        // Saved only at the end, so a business that goes to customers always has areas.
        if (index < steps.length - 1) {
          setStep(steps[index + 1]);
          return;
        }
        const { works, areas, website } = toSave();
        const changed = await updateApproved({ works, areas, website });
        setApp(changed);
        setForm(pick(changed));
        setArea('');
        setStep(null);
        return;
      }
      const saved = await saveApplication(toSave());
      setApp(saved);
      setForm(pick(saved));
      setArea('');
      if (at === 'review') {
        setApp(await submitApplication());
        setStep(null);
      } else {
        setStep(steps[index + 1]);
      }
    } catch (e) {
      setError(applicationError(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleWorks = (w: Works) => {
    setError(null);
    setForm((f) => ({
      ...f,
      works: f.works.includes(w) ? f.works.filter((x) => x !== w) : [...f.works, w],
    }));
  };

  const addArea = () => {
    const nextAreas = areasWith(form.areas, area);
    if (nextAreas.length > MAX_AREAS) {
      setError(`You can add up to ${MAX_AREAS} areas.`);
      return;
    }
    set({ areas: nextAreas });
    setArea('');
  };

  const heading: Record<Step, { title: string; subtitle: string }> = {
    company: {
      title: 'About your business',
      subtitle: 'We use this to check your business is real. Once approved, you get the orange tick.',
    },
    works: { title: 'How you work', subtitle: 'Choose everything that fits.' },
    areas: {
      title: 'Areas you cover',
      subtitle: 'Once you’re approved these show on your profile. They never add pins to the map.',
    },
    proof: {
      title: 'Show it’s real',
      subtitle:
        'Record a short live video: say the numbers to the selfie camera, then show your business. Documents help too.',
    },
    review: { title: 'Check and send', subtitle: 'We reply within 2 working days. You can post while you wait.' },
  };

  return (
    <AuthScreen
      // A fresh screen for each step, so the next one starts at the top.
      key={at}
      title={heading[at].title}
      subtitle={heading[at].subtitle}
      onBack={back}
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title={approved && index === steps.length - 1 ? 'Save' : at === 'review' ? 'Send for checking' : 'Continue'} onPress={next} loading={busy} />
          {index === 0 && (!app || app.status === 'draft') ? (
            <Button title={exitLabel} variant="secondary" onPress={onExit} disabled={busy} />
          ) : null}
        </>
      }>
      <View
        style={styles.progress}
        accessibilityRole="progressbar"
        accessibilityLabel={`Step ${index + 1} of ${steps.length}`}>
        {steps.map((s, i) => (
          <View
            key={s}
            style={[styles.bar, { backgroundColor: i <= index ? BRAND.accent : theme.border }]}
          />
        ))}
      </View>

      {app?.decision_reason && app.status !== 'approved' && app.status !== 'submitted' ? (
        <FormMessage tone="info">{`From the Phixr team: ${app.decision_reason}`}</FormMessage>
      ) : null}

      {at === 'company' ? (
        <>
          <PickField
            label="Country it’s registered in"
            placeholder="Choose a country"
            options={COUNTRIES}
            value={country}
            onPick={(c) => {
              if (c === country) return;
              // Another register's number means nothing there.
              setNumber('');
              set({ country: c, us_state: null });
            }}
          />
          {country === 'US' ? (
            <PickField
              label="State"
              placeholder="Choose a state"
              options={US_STATES}
              value={form.us_state ?? null}
              onPick={(c) => set({ us_state: c })}
            />
          ) : null}
          <TextField
            label="Name people know you by"
            placeholder="e.g. Corner Café"
            value={form.trading_name}
            onChangeText={(v) => set({ trading_name: v })}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={80}
          />
          <TextField
            label="Registered name"
            placeholder="e.g. Corner Café Manchester Ltd"
            hint="The legal name. If you’re a sole trader, your own name."
            value={form.registered_name}
            onChangeText={(v) => set({ registered_name: v })}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={120}
          />
          <View style={styles.gap}>
            <TextField
              label="Type of business"
              placeholder="e.g. Restaurant"
              value={form.business_type}
              onChangeText={(v) => set({ business_type: v })}
              maxLength={60}
            />
            <View style={styles.chips}>
              {TYPE_IDEAS.map((t) => (
                <Chip
                  key={t}
                  label={t}
                  selected={form.business_type.trim() === t}
                  onPress={() => set({ business_type: t })}
                />
              ))}
            </View>
          </View>
          <TextField
            label="What you do"
            placeholder="e.g. Home care for adults and children"
            hint="Only the Phixr team sees this."
            value={form.about ?? ''}
            onChangeText={(v) => set({ about: v })}
            multiline
            maxLength={MAX_ABOUT}
          />
          <TextField
            label="Website (optional)"
            placeholder="e.g. yourbusiness.co.uk"
            value={form.website}
            onChangeText={(v) => set({ website: v })}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            maxLength={200}
          />
          <TextField
            label={register.label.includes('(') ? `${register.label}, optional` : `${register.label} (optional)`}
            placeholder={country === 'GB' ? 'e.g. 01234567' : ''}
            hint={
              country === 'GB'
                ? 'From Companies House. Leave it blank if you don’t have one.'
                : `Our team will check this with ${register.from}. Leave it blank if you don’t have one.`
            }
            value={form.company_number}
            onChangeText={(v) => {
              setTypedNumber(true);
              setNumber(v);
            }}
            onFocus={() => {
              inNumber.current = true;
            }}
            onBlur={() => {
              inNumber.current = false;
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={country === 'GB' ? 14 : 32}
          />
          <Reveal on={numberNews} when={() => inNumber.current || !Keyboard.isVisible()}>
            <CompanyMatch
              checking={company.checking}
              answer={company.answer}
              confirmed={ours !== '' && ours === cleanCompanyNumber(form.company_number)}
              onYes={() => {
                const said = company.answer;
                if (said?.status !== 'found') return;
                setOurs(cleanCompanyNumber(form.company_number));
                // Their legal name, unless they typed the same one.
                if (!sameCompanyName(form.registered_name, said.name)) {
                  setFilled({ name: said.name, before: form.registered_name });
                  set({ registered_name: said.name });
                } else setError(null);
              }}
              onNo={() => {
                setNumber('');
                setError('Check the number and type it again, or leave it blank.');
              }}
            />
          </Reveal>
        </>
      ) : null}

      {at === 'works'
        ? WORKS_OPTIONS.map((o) => {
            const on = form.works.includes(o.key);
            return (
              <Pressable
                key={o.key}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() => toggleWorks(o.key)}
                style={[styles.option, { borderColor: on ? BRAND.accent : theme.border }]}>
                <Ionicons
                  name={on ? 'checkbox' : 'square-outline'}
                  size={24}
                  color={on ? BRAND.accent : theme.textSecondary}
                />
                <View style={styles.optionText}>
                  <ThemedText type="smallBold">{o.label}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {o.hint}
                  </ThemedText>
                </View>
              </Pressable>
            );
          })
        : null}
      {at === 'works' && approved ? (
        <TextField
          label="Website (optional)"
          value={form.website}
          onChangeText={(v) => set({ website: v })}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          maxLength={200}
        />
      ) : null}

      {at === 'areas' ? (
        <>
          <TextField
            label="Town, city or borough"
            placeholder="e.g. Salford"
            value={area}
            onChangeText={(v) => {
              setError(null);
              setArea(v);
            }}
            onSubmitEditing={addArea}
            submitBehavior="submit"
            returnKeyType="done"
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={MAX_AREA_LENGTH}
            accessoryRight={
              area.trim() ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Add area" onPress={addArea} hitSlop={10}>
                  <Ionicons name="add-circle" size={26} color={BRAND.accent} />
                </Pressable>
              ) : null
            }
          />
          {hints.length > 0 ? (
            <View style={styles.chips} accessibilityLabel="Suggested towns">
              {hints.map((n) => (
                <Chip
                  key={n}
                  label={n}
                  trailingIcon="add"
                  onPress={() => {
                    const nextAreas = areasWith(form.areas, n);
                    if (nextAreas.length > MAX_AREAS) {
                      setError(`You can add up to ${MAX_AREAS} areas.`);
                      return;
                    }
                    set({ areas: nextAreas });
                    setArea('');
                  }}
                />
              ))}
            </View>
          ) : null}
          <View style={styles.chips}>
            {form.areas.map((a) => (
              <Chip
                key={a}
                label={a}
                selected
                trailingIcon="close"
                onPress={() => set({ areas: form.areas.filter((x) => x !== a) })}
              />
            ))}
          </View>
        </>
      ) : null}

      {at === 'proof' ? (
        <ProofPanel
          subject="company"
          subjectId={null}
          name={form.trading_name.trim() || 'your business'}
          onChange={(all) => {
            const has = all.some((p) => p.kind === 'video');
            setHasVideo(has);
            if (has) setError(null);
          }}
        />
      ) : null}

      {at === 'review' ? <ApplicationSummary fields={form} /> : null}
    </AuthScreen>
  );
}

/** The list with a typed area added, ignoring blanks and repeats. */
function areasWith(areas: string[], typed: string): string[] {
  const t = typed.trim().replace(/\s+/g, ' ');
  if (!t || areas.some((a) => a.toLowerCase() === t.toLowerCase())) return areas;
  return [...areas, t];
}

const styles = StyleSheet.create({
  progress: { flexDirection: 'row', gap: 6 },
  bar: { flex: 1, height: 4, borderRadius: 2 },
  gap: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1.5,
    borderRadius: 14,
    padding: 14,
  },
  optionText: { flex: 1, gap: 2 },
});
