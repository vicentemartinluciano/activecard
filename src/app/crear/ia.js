import Feather from "@expo/vector-icons/Feather";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { Button, Card, Chip, Field, Screen } from "../../components/ui";
import Collapsible from "../../components/Collapsible";
import { useReducedMotion } from "../../components/useReducedMotion";
import { getDeck } from "../../db/decks";
import { locationLabel } from "../../lib/libraryLocation";
import FolderPicker from "../../components/FolderPicker";
import { listFolders } from "../../db/folders";
import { setDraft } from "../../lib/draftStore";
import { pickStudyFile } from "../../lib/files";
import {
  generateCardsFromPdf,
  generateCardsFromText,
  resolveImageMarkers,
} from "../../lib/generator";
import { fetchNotionImages, fetchNotionPage } from "../../lib/notion";
import { colors, font, radius, spacing, type } from "../../theme";

const SOURCES = [
  { key: "texto", label: "Texto", icon: "type" },
  { key: "archivo", label: "Archivo", icon: "file" },
  { key: "notion", label: "Notion", icon: "globe" },
];

const NATIVE_DRIVER = Platform.OS !== "web";

function GenerationProgressBar({ reducedMotion }) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reducedMotion || typeof Animated?.loop !== "function" || typeof Animated?.timing !== "function") {
      progress.setValue(0.5);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1400,
        ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
        useNativeDriver: NATIVE_DRIVER,
      })
    );
    loop.start();
    return () => loop.stop?.();
  }, [progress, reducedMotion]);

  return (
    <View style={styles.progressTrack} pointerEvents="none">
      <Animated.View
        style={[
          styles.progressBand,
          {
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-120, 260],
                }),
              },
            ],
          },
        ]}
      />
    </View>
  );
}

// Fuente de material → IA (opcional) → preselección.
export default function CrearConIA() {
  const router = useRouter();
  const reducedMotion = useReducedMotion();
  const { folderId, deckId } = useLocalSearchParams();
  const [targetDeck, setTargetDeck] = useState(null);
  const lock = useRef(false);
  const [destination, setDestination] = useState(folderId == null || folderId === 'root' ? null : Number(folderId));
  const [folders, setFolders] = useState([]);
  const [locationsLoaded, setLocationsLoaded] = useState(false);
  const [mode, setMode] = useState("conceptos_clave");
  const [source, setSource] = useState("texto"); // 'texto' | 'archivo' | 'notion'
  const [text, setText] = useState("");
  const [notionUrl, setNotionUrl] = useState("");
  const [customInstruction, setCustomInstruction] = useState("");
  const [busy, setBusy] = useState(null); // string de estado o null
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setLocationsLoaded(false); setTargetDeck(null);
    Promise.all([listFolders(), deckId ? getDeck(Number(deckId)) : Promise.resolve(null)]).then(([items, deck]) => { if (alive) { setFolders(items); setTargetDeck(deck); if (deckId && !deck) { setError('El mazo de destino ya no existe. Volvé a Biblioteca.'); return; } if (deck) setDestination(deck.folder_id ?? null); setLocationsLoaded(true); } }).catch(() => { if (alive) setError('No pudimos cargar las ubicaciones. Volvé a intentar desde la carpeta.'); });
    return () => { alive = false; };
  }, [deckId]);
  const customReady = locationsLoaded && (destination == null || folders.some((f) => f.id === destination)) && (mode !== "personalizado" || customInstruction.trim().length > 0);

  const run = async (fn) => {
    if (lock.current) return;
    lock.current = true; setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      lock.current = false; setBusy(null);
    }
  };

  const goPreselect = async (cards, label) => {
    await setDraft(cards, label, { folderId: destination, deckId: targetDeck?.id ?? null, createNewDeck: !targetDeck });
    router.push("/crear/preseleccion");
  };

  const generateFromText = () =>
    run(async () => {
      if (!text.trim() || !customReady) return;
      setBusy("ActiveCard está leyendo el material…");
      const cards = await generateCardsFromText(text, mode, customInstruction);
      await goPreselect(cards, "texto pegado");
    });

  const generateFromFile = () =>
    run(async () => {
      if (!customReady) return;
      const file = await pickStudyFile();
      if (!file) return;
      setBusy(`ActiveCard está leyendo "${file.name}"…`);
      const cards =
        file.kind === "pdf"
          ? await generateCardsFromPdf(file.base64, mode, customInstruction)
          : await generateCardsFromText(file.text, mode, customInstruction);
      await goPreselect(cards, file.name);
    });

  const generateFromNotion = () =>
    run(async () => {
      if (!notionUrl.trim() || !customReady) return;
      setBusy("Leyendo la página de Notion…");
      const page = await fetchNotionPage(notionUrl);
      let imageMap = {};
      if (page.images && page.images.length) {
        setBusy(`Descargando ${page.images.length} imagen(es)…`);
        imageMap = await fetchNotionImages(page.images);
      }
      setBusy(`ActiveCard está leyendo "${page.title}"…`);
      const cards = await generateCardsFromText(page.text, mode, customInstruction);
      await goPreselect(resolveImageMarkers(cards, imageMap), page.title);
    });

  if (busy) {
    return (
      <Screen style={styles.center}>
        <Stack.Screen options={{ title: "Generar con IA" }} />
        <Card style={styles.busyCard}>
          <ActivityIndicator color={colors.accentText} size="large" />
          <Text style={[type.heading, styles.busyTitle]}>{busy}</Text>
          <GenerationProgressBar reducedMotion={reducedMotion} />
          <Text style={[type.small, { textAlign: "center" }]}>
            Esto puede tardar un poco según el tamaño del material.
          </Text>
        </Card>
      </Screen>
    );
  }

  return (
    <Screen variant="form">
      <Stack.Screen options={{ title: "Generar con IA" }} />
      <ScrollView contentContainerStyle={{ gap: spacing.lg, paddingBottom: spacing.xl }}>
        {targetDeck ? <Text style={type.small}>Se agregarán a {locationLabel(folders, targetDeck.folder_id)} / {targetDeck.name}</Text> : <FolderPicker folders={folders} value={destination} onChange={setDestination} disabled={!locationsLoaded} />}
        <Card style={{ gap: spacing.md }}>
          <View style={styles.section}>
            <Text style={type.label}>Fuente del material</Text>
            <View style={styles.sourceRow}>
              {SOURCES.map((s) => {
                const active = source === s.key;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={s.label}
                    accessibilityState={{ selected: active }}
                    key={s.key}
                    onPress={() => setSource(s.key)}
                    style={({ pressed, hovered }) => [
                      styles.sourceTile,
                      active && styles.sourceTileActive,
                      hovered && !active && styles.sourceTileHover,
                      pressed && { opacity: 0.78, transform: [{ scale: 0.98 }] },
                    ]}
                  >
                    <Feather
                      name={s.icon}
                      size={22}
                      color={active ? colors.accentText : colors.textMuted}
                    />
                    <Text style={[styles.sourceLabel, active && { color: colors.accentText }]}>
                      {s.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </Card>

        {source === "texto" ? (
          <Card style={styles.section}>
            <Field
              value={text}
              onChangeText={setText}
              placeholder="Pegá acá tus apuntes, un capítulo, ideas de un libro…"
              multiline
              style={{ minHeight: 220 }}
            />
            <Button
              label="Generar tarjetas con IA"
              kind="primary"
              onPress={generateFromText}
              disabled={!text.trim() || !customReady}
            />
          </Card>
        ) : null}

        {source === "archivo" ? (
          <Card style={styles.section}>
            <Text style={type.small}>
              PDF, TXT o Markdown. En Android podés elegir archivos de Google Drive desde el
              selector (los Google Docs, exportalos a PDF primero).
            </Text>
            <Button
              label="Elegir archivo y generar"
              kind="primary"
              onPress={generateFromFile}
              disabled={!customReady}
            />
          </Card>
        ) : null}

        {source === "notion" ? (
          <Card style={styles.section}>
            <Field
              value={notionUrl}
              onChangeText={setNotionUrl}
              placeholder="Pegá el enlace de la página de Notion…"
              autoCapitalize="none"
            />
            <Text style={type.small}>
              La página tiene que estar compartida con tu integración (menú ··· → Connections).
            </Text>
            <Button
              label="Leer página y generar"
              kind="primary"
              onPress={generateFromNotion}
              disabled={!notionUrl.trim() || !customReady}
            />
          </Card>
        ) : null}

        <Collapsible title="Opciones de generación" summary={mode === 'conceptos_clave' ? 'Conceptos clave' : mode === 'completo' ? 'Creación completa' : 'Personalizado'}>
          <View style={styles.section}>
            <Text style={type.label}>¿Qué extraer del material?</Text>
            <View style={styles.chipRow}>
              <Chip
                label="Solo conceptos clave"
                active={mode === "conceptos_clave"}
                onPress={() => setMode("conceptos_clave")}
              />
              <Chip
                label="Creación completa"
                active={mode === "completo"}
                onPress={() => setMode("completo")}
              />
              <Chip
                label="Personalizado"
                active={mode === "personalizado"}
                onPress={() => setMode("personalizado")}
              />
            </View>
            {mode === "personalizado" ? (
              <Field
                value={customInstruction}
                onChangeText={setCustomInstruction}
                placeholder="Ej: extraé solo fechas y nombres propios, en tarjetas cortas…"
                multiline
                style={{ minHeight: 80 }}
              />
            ) : null}
          </View>

        </Collapsible>
        {error ? (
          <View accessibilityRole="alert" style={styles.errorBox}>
            <Feather name="alert-triangle" size={16} color={colors.danger} />
            <Text style={styles.error}>{error}</Text>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  },
  section: {
    gap: spacing.md,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  sourceRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  sourceTile: {
    flex: 1,
    minWidth: 0,
    minHeight: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.surfaceHigh,
  },
  sourceTileHover: {
    borderColor: colors.cardBorderHover,
    backgroundColor: "#202432",
  },
  sourceTileActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
  sourceLabel: {
    fontSize: 14,
    ...font(600),
    color: colors.textMuted,
  },
  busyCard: {
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.lg,
  },
  busyTitle: {
    fontSize: 18,
    textAlign: "center",
  },
  progressTrack: {
    width: "100%",
    maxWidth: 260,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.track,
    overflow: "hidden",
  },
  progressBand: {
    width: 110,
    height: "100%",
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: "rgba(229,72,77,0.10)",
    borderWidth: 1,
    borderColor: "rgba(229,72,77,0.35)",
  },
  error: {
    flex: 1,
    color: colors.danger,
    fontSize: 14,
    lineHeight: 20,
  },
});
