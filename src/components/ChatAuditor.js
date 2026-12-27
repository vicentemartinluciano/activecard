import Feather from "@expo/vector-icons/Feather";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSyncHold, useSyncRefresh } from "./useSyncRefresh";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { createCard, deleteCard, getCard, updateCardText } from "../db/cards";
import { listDeckFilesMeta } from "../db/deckFiles";
import { saveConnection } from "../db/connections";
import { createDeck, deleteDeck, getDeck, listDecks, renameDeck, setDeckFolder } from "../db/decks";
import { createFolder, deleteFolder, getFolder, renameFolder } from "../db/folders";
import {
  addGymMessage,
  createGymChat,
  getGymChat,
  listGymMessages,
  renameGymChat,
  setGymChatDraft,
  updateGymMessageMetadata,
} from "../db/gymChats";
import { resolveGymCardChoice, runGymAssistant } from "../lib/gymAssistant";
import { pickGymFiles } from "../lib/files";
import { toPlainText } from "../lib/richtext";
import { colors, font, radius, spacing, type } from "../theme";
import BrainMark from "./BrainMark";
import CardAttachmentSheet from "./CardAttachmentSheet";
import ActionSheet from "./ActionSheet";
import RichText from "./RichText";
import StarField from "./StarField";
import VoiceInput from "./VoiceInput";
import { Button, confirmAsync, Field } from "./ui";

const titleFrom = (text) => {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > 44 ? `${clean.slice(0, 44)}…` : clean || "Nueva charla";
};

export function isGymSendShortcut(event) {
  if (!event) return false;
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}

function AttachmentPills({ items = [], onRemove }) {
  if (!items.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.attachmentScroller}
      contentContainerStyle={styles.attachmentRow}
    >
      {items.map((item) => {
        const id = item.cardId || item.id;
        return (
          <View key={id} style={styles.attachmentPill}>
            <Feather name="file-text" size={14} color="#00F2FE" />
            <View style={styles.attachmentCopy}>
              <Text style={styles.attachmentTitle} numberOfLines={1}>{toPlainText(item.front)}</Text>
              <Text style={styles.attachmentDeck} numberOfLines={1}>{item.deckName || "Tarjeta"}</Text>
            </View>
            {onRemove ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Quitar tarjeta ${toPlainText(item.front) || "adjunta"}`}
                onPress={() => onRemove(id)}
                hitSlop={8}
              >
                <Feather name="x" size={15} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

function SourcePills({ items = [], onRemove }) {
  if (!items.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.attachmentScroller}
      contentContainerStyle={styles.attachmentRow}
    >
      {items.map((item, index) => (
        <View key={`${item.name}-${index}`} style={styles.sourcePill}>
          <Feather name={item.mimeType?.startsWith("image/") ? "image" : "file"} size={14} color="#42DCE7" />
          <Text style={styles.attachmentTitle} numberOfLines={1}>{item.name}</Text>
          {onRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Quitar archivo ${item.name}`}
              onPress={() => onRemove(index)}
              hitSlop={8}
            >
              <Feather name="x" size={15} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </ScrollView>
  );
}

function DeckFilePills({ items = [], onRemove }) {
  if (!items.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.attachmentScroller}
      contentContainerStyle={styles.attachmentRow}
    >
      {items.map((item) => (
        <View key={`deck-file-${item.id}`} style={styles.sourcePill}>
          <Feather name={item.mime_type?.startsWith("image/") ? "image" : "paperclip"} size={14} color="#9BB4FF" />
          <View style={styles.attachmentCopy}>
            <Text style={styles.attachmentTitle} numberOfLines={1}>{item.name}</Text>
            <Text style={styles.attachmentDeck} numberOfLines={1}>{item.deckName ? `Mazo · ${item.deckName}` : "Archivo del mazo"}</Text>
          </View>
          {onRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Excluir ${item.name} de esta charla`}
              onPress={() => onRemove(item.id)}
              hitSlop={8}
            >
              <Feather name="x" size={15} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </ScrollView>
  );
}

const ACTION_LABELS = {
  edit_card: "CAMBIO PROPUESTO",
  create_card: "TARJETA PROPUESTA",
  delete_card: "ELIMINACIÓN PROPUESTA",
  create_cards: "TARJETAS PROPUESTAS",
  create_deck: "MAZO PROPUESTO",
  rename_deck: "CAMBIO DE MAZO",
  move_deck: "UBICACIÓN PROPUESTA",
  delete_deck: "ELIMINACIÓN DE MAZO",
  create_folder: "CARPETA PROPUESTA",
  rename_folder: "CAMBIO DE CARPETA",
  delete_folder: "ELIMINACIÓN DE CARPETA",
};

function ActionPreview({ message, onConfirm, onChoose, onToggleDeleteDeck, busy }) {
  const action = message.metadata?.action;
  if (!action) return null;
  if (action.type === "choose_card") {
    const options = Array.isArray(action.options) ? action.options : [];
    const selectedCardId = action.selectedCardId;
    return (
      <View style={styles.actionCard}>
        {options.map((option) => (
          <Pressable
            key={option.cardId}
            disabled={selectedCardId != null || busy}
            onPress={() => onChoose(message, option.cardId)}
            style={[styles.optionRow, selectedCardId != null && option.cardId !== selectedCardId && { opacity: 0.45 }]}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.optionTitle} numberOfLines={2}>{option.front}</Text>
              <Text style={type.small}>{option.deckName}</Text>
            </View>
            <Feather name={selectedCardId === option.cardId ? "check" : "chevron-right"} size={18} color={selectedCardId === option.cardId ? "#00F2FE" : colors.textMuted} />
          </Pressable>
        ))}
      </View>
    );
  }
  if (!ACTION_LABELS[action.type]) return null;
  const done = action.status === "done";
  const destructive = ["delete_card", "delete_deck", "delete_folder"].includes(action.type);
  const cards = action.cards || [];
  return (
    <View style={styles.actionCard}>
      <Text style={styles.actionEyebrow}>{ACTION_LABELS[action.type]}</Text>
      {action.before ? (
        <View style={styles.beforeBox}>
          <Text style={styles.miniLabel}>ANTES</Text>
          <Text style={styles.previewText}>{toPlainText(action.before.front || action.before.name)}</Text>
          {action.before.back ? <RichText text={action.before.back} style={styles.previewMuted} /> : null}
        </View>
      ) : null}
      {["edit_card", "create_card"].includes(action.type) ? (
        <View style={{ gap: spacing.xs }}>
          <Text style={styles.miniLabel}>{action.type === "edit_card" ? "DESPUÉS" : "FRENTE"}</Text>
          <Text style={styles.previewText}>{toPlainText(action.front)}</Text>
          <RichText text={action.back} style={styles.previewMuted} />
        </View>
      ) : null}
      {action.name ? (
        <View style={{ gap: 3 }}>
          <Text style={styles.miniLabel}>NOMBRE FINAL</Text>
          <Text style={styles.previewText}>{action.name}</Text>
          {action.locationLabel ? <Text style={styles.previewMuted}>{action.locationLabel}</Text> : null}
        </View>
      ) : null}
      {action.type === "move_deck" ? (
        <Text style={styles.previewText}>{action.locationLabel || "Sin carpeta"}</Text>
      ) : null}
      {action.locationLabel && !action.name && action.type !== "move_deck" ? (
        <Text style={styles.previewMuted}>{action.locationLabel}</Text>
      ) : null}
      {cards.length ? (
        <View style={{ gap: spacing.xs }}>
          <Text style={styles.miniLabel}>{cards.length} {cards.length === 1 ? "TARJETA" : "TARJETAS"}</Text>
          {cards.slice(0, 6).map((card, index) => (
            <View key={`${card.front}-${index}`} style={styles.proposedCard}>
              <Text style={styles.previewText}>{toPlainText(card.front)}</Text>
              <RichText text={card.back} style={styles.previewMuted} />
            </View>
          ))}
          {cards.length > 6 ? <Text style={styles.previewMuted}>Y {cards.length - 6} más…</Text> : null}
        </View>
      ) : null}
      {action.type === "delete_deck" ? (
        <Text style={styles.previewMuted}>
          {action.before?.card_count || 0} tarjetas · {action.before?.idea_count || 0} ideas
        </Text>
      ) : null}
      {action.type === "delete_folder" ? (
        <View style={{ gap: spacing.xs }}>
          <Text style={styles.previewMuted}>Marcá los mazos que también querés eliminar. Los demás quedarán sueltos.</Text>
          {(action.decks || []).map((deck) => {
            const selected = (action.deleteDeckIds || []).includes(deck.id);
            return (
              <Pressable key={deck.id} disabled={done || busy} onPress={() => onToggleDeleteDeck(message, deck.id)} style={styles.deleteChoice}>
                <View style={[styles.deleteCheck, selected && styles.deleteCheckActive]}>
                  {selected ? <Feather name="check" size={13} color="#FFFFFF" /> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optionTitle}>{deck.name}</Text>
                  <Text style={styles.previewMuted}>{deck.card_count || 0} tarjetas · {deck.idea_count || 0} ideas</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <Button
        label={done ? "Aplicado" : destructive ? "Revisar eliminación" : "Confirmar"}
        kind={destructive ? "danger" : "primary"}
        busy={busy && !done}
        disabled={done || busy}
        onPress={() => onConfirm(message)}
      />
    </View>
  );
}

export default function ChatAuditor({ card = null, chatId = null, onDone = null, root = false }) {
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const routeChatId = params.chatId ? Number(params.chatId) : null;
  const originCardId = card?.id || null;
  const hasEmbeddedCard = originCardId != null;
  // El repaso vive en la misma ruta mientras cambia de tarjeta. No tomamos un
  // chatId viejo de sus params: cada rayo abre su propia charla y su propia
  // referencia de origen. En la pantalla independiente sí hidratamos por URL.
  const persistentChatId = chatId || (!hasEmbeddedCard ? routeChatId : null) || null;
  const [session, setSession] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [nativeInputHeight, setNativeInputHeight] = useState(44);
  const addButtonRef = useRef(null);
  const composerInputRef = useRef(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false);
  const [attachments, setAttachments] = useState([]);
  const [sourceAttachments, setSourceAttachments] = useState([]);
  const [deckContextFiles, setDeckContextFiles] = useState([]);
  const [excludedDeckFileIds, setExcludedDeckFileIds] = useState([]);
  const [destructiveMessage, setDestructiveMessage] = useState(null);
  const [destructiveText, setDestructiveText] = useState("");
  const scrollRef = useRef(null);
  const saveTimer = useRef(null);
  const composerExpanded = composerFocused || input.includes("\n") || input.length > 48;

  const collapseComposer = useCallback(() => {
    composerInputRef.current?.blur?.();
    if (Platform.OS !== "web") Keyboard.dismiss();
    setComposerFocused(false);
  }, []);

  useLayoutEffect(() => {
    if (Platform.OS !== "web") return undefined;
    const node = composerInputRef.current;
    if (!node?.style) return undefined;
    if (!composerExpanded) {
      node.style.height = "";
      node.style.overflowY = "";
      return undefined;
    }
    const resize = () => {
      const prevMin = node.style.minHeight;
      node.style.minHeight = "0px";
      node.style.height = "0px";
      const natural = Math.max(44, node.scrollHeight);
      node.style.minHeight = prevMin;
      const target = Math.min(220, natural);
      node.style.height = `${target}px`;
      node.style.overflowY = natural > 220 ? "auto" : "hidden";
    };
    resize();
    if (typeof ResizeObserver === "undefined") return undefined;
    let lastWidth = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === lastWidth) return;
      lastWidth = node.clientWidth;
      resize();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [composerExpanded, input, windowWidth]);
  useSyncHold(busy);
  useSyncRefresh(useCallback(() => {
    if (!session?.id) return; // La nueva charla sin enviar conserva su borrador.
    Promise.all([getGymChat(session.id), listGymMessages(session.id)]).then(([chat, rows]) => {
      clearTimeout(saveTimer.current);
      if (!chat) { setError("Esta conversación se eliminó en otro dispositivo. Tu texto sigue disponible."); setSession({ id: null, title: "Nueva charla", origin_card_id: null, draft_text: "" }); setMessages([]); return; }
      setSession(chat); setMessages(rows); setInput(chat.draft_text || "");
      setDestructiveMessage(null); setDestructiveText("");
    }).catch(() => setError("No pudimos actualizar esta conversación."));
  }, [session]));

  const hydrateAction = useCallback(async (turn) => {
    const action = turn.action;
    if (!action) return action;
    if (["edit_card", "delete_card"].includes(action.type) && action.cardId) {
      const before = await getCard(action.cardId);
      return before ? { ...action, before: { front: before.front, back: before.back, deck_id: before.deck_id } } : action;
    }
    if (["rename_deck", "move_deck", "delete_deck"].includes(action.type) && action.deckId) {
      const [before, allDecks, folder] = await Promise.all([
        getDeck(action.deckId),
        listDecks(),
        action.folderId ? getFolder(action.folderId) : null,
      ]);
      const summary = allDecks.find((deck) => deck.id === action.deckId);
      return {
        ...action,
        before: before ? { ...before, card_count: summary?.card_count || 0, idea_count: summary?.idea_count || 0 } : null,
        locationLabel: action.type === "move_deck" ? (folder ? `Carpeta: ${folder.name}` : "Sin carpeta") : undefined,
      };
    }
    if (["rename_folder", "delete_folder"].includes(action.type) && action.folderId) {
      const [before, allDecks] = await Promise.all([getFolder(action.folderId), listDecks()]);
      const children = allDecks.filter((deck) => Number(deck.folder_id) === action.folderId);
      return { ...action, before, decks: children };
    }
    if (action.type === "create_deck" && action.folderId) {
      const folder = await getFolder(action.folderId);
      return { ...action, locationLabel: folder ? `Carpeta: ${folder.name}` : "Sin carpeta" };
    }
    if (action.type === "create_cards" && action.deckId) {
      const deck = await getDeck(action.deckId);
      return { ...action, locationLabel: deck ? `Mazo: ${deck.name}` : "Mazo" };
    }
    return action;
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (persistentChatId) {
        const [chat, savedMessages] = await Promise.all([
          getGymChat(persistentChatId),
          listGymMessages(persistentChatId),
        ]);
        if (!alive) return;
        if (!chat) throw new Error("Esta conversación ya no existe.");
        setSession(chat);
        setMessages(savedMessages);
        setInput(chat?.draft_text || "");
        return;
      }
      if (!alive) return;
      // La charla todavía es efímera. Se crea en SQLite recién con el primer
      // envío, así abrir y cerrar el Gimnasio no ensucia el historial.
      setMessages([]);
      setInput("");
      setAttachments([]);
      setSourceAttachments([]);
      setExcludedDeckFileIds([]);
      setSession({
        id: null,
        title: "Nueva charla",
        origin_card_id: originCardId,
        origin_front: card?.front || null,
        origin_back: card?.back || null,
        draft_text: "",
      });
    })().catch((e) => setError(e.message || String(e)));
    return () => {
      alive = false;
      clearTimeout(saveTimer.current);
    };
  }, [card?.back, card?.front, originCardId, persistentChatId]);

  useEffect(() => {
    setExcludedDeckFileIds([]);
  }, [persistentChatId, originCardId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const deckIds = new Set();
      if (Number.isInteger(Number(card?.deck_id)) && Number(card.deck_id) > 0) {
        deckIds.add(Number(card.deck_id));
      } else if (session?.origin_card_id) {
        try {
          const originRow = await getCard(session.origin_card_id);
          if (Number.isInteger(Number(originRow?.deck_id)) && Number(originRow.deck_id) > 0) {
            deckIds.add(Number(originRow.deck_id));
          }
        } catch {}
      }
      for (const item of attachments) {
        const id = Number(item?.deck_id || item?.deckId);
        if (Number.isInteger(id) && id > 0) deckIds.add(id);
      }
      for (const msg of messages) {
        for (const item of msg?.metadata?.attachments || []) {
          const id = Number(item?.deckId || item?.deck_id);
          if (Number.isInteger(id) && id > 0) deckIds.add(id);
        }
      }
      if (!deckIds.size) {
        if (alive) setDeckContextFiles([]);
        return;
      }
      const [fileLists, allDecks] = await Promise.all([
        Promise.all([...deckIds].map((id) => listDeckFilesMeta(id).catch(() => []))),
        listDecks().catch(() => []),
      ]);
      if (!alive) return;
      const deckNameById = Object.fromEntries((allDecks || []).map((d) => [d.id, d.name]));
      const byId = new Map();
      for (const list of fileLists) {
        for (const row of list || []) {
          if (!byId.has(row.id)) {
            byId.set(row.id, { ...row, deckName: deckNameById[row.deck_id] || "" });
          }
        }
      }
      setDeckContextFiles([...byId.values()]);
    })().catch(() => {
      if (alive) setDeckContextFiles([]);
    });
    return () => {
      alive = false;
    };
  }, [attachments, card?.deck_id, messages, session?.origin_card_id]);

  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      () => {
        setKeyboardOpen(true);
        requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
      }
    );
    const hide = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
      () => setKeyboardOpen(false)
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const changeInput = (value) => {
    if (!value) setNativeInputHeight(44);
    setInput(value);
    clearTimeout(saveTimer.current);
    if (session?.id) saveTimer.current = setTimeout(() => setGymChatDraft(session.id, value).catch(() => {}), 250);
  };

  const ensureSession = async () => {
    if (session?.id) return session;
    const id = await createGymChat({ originCardId: session?.origin_card_id || originCardId });
    const chat = await getGymChat(id);
    if (!chat) throw new Error("No pudimos crear la conversación.");
    setSession(chat);
    if (!hasEmbeddedCard) router.setParams({ chatId: String(id) });
    return chat;
  };

  const appendAssistant = async (turn, chat = session) => {
    const action = await hydrateAction(turn);
    const id = await addGymMessage(chat.id, "assistant", turn.message, action ? { action } : null);
    const row = { id, chat_id: chat.id, role: "assistant", text: turn.message, metadata: action ? { action } : null };
    setMessages((current) => [...current, row]);
    return row;
  };

  const send = async () => {
    const typedText = input.trim();
    if ((!typedText && attachments.length === 0 && sourceAttachments.length === 0) || busy || !session) return;
    setBusy(true);
    setError("");
    try {
      const chat = await ensureSession();
      const text = typedText || (sourceAttachments.length
        ? `Adjunté ${sourceAttachments.length} ${sourceAttachments.length === 1 ? "fuente" : "fuentes"}.`
        : `Adjunté ${attachments.length} ${attachments.length === 1 ? "tarjeta" : "tarjetas"}.`);
      const metadata = attachments.length || sourceAttachments.length
        ? {
            attachments: attachments.map((item) => ({
              cardId: item.id,
              deckId: item.deck_id,
              deckName: item.deckName,
              front: toPlainText(item.front).slice(0, 220),
            })),
            sources: sourceAttachments,
          }
        : null;
      clearTimeout(saveTimer.current);
      const id = await addGymMessage(chat.id, "user", text, metadata);
      const userMessage = { id, chat_id: chat.id, role: "user", text, metadata };
      const next = [...messages, userMessage];
      setMessages(next);
      setInput("");
      setNativeInputHeight(44);
      setAttachments([]);
      setSourceAttachments([]);
      await setGymChatDraft(chat.id, "");
      if (messages.length === 0 && chat.title === "Nueva charla") {
        const title = titleFrom(typedText || sourceAttachments[0]?.name || toPlainText(attachments[0]?.front || "Tarjetas adjuntas"));
        await renameGymChat(chat.id, title);
        setSession((current) => ({ ...current, title }));
      }
      const origin = card || (chat.origin_card_id ? await getCard(chat.origin_card_id) : null);
      const turn = await runGymAssistant({ originCard: origin, messages: next, excludedDeckFileIds });
      await appendAssistant(turn, chat);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const addSources = async () => {
    setError("");
    try {
      const picked = await pickGymFiles();
      if (picked.length) {
        setSourceAttachments((current) => [...current, ...picked].slice(0, 6));
      }
    } catch (e) {
      setError(e.message || String(e));
    }
  };

  const chooseCard = async (message, cardId) => {
    if (busy) return;
    setBusy(true);
    try {
      const action = message.metadata.action;
      const origin = card || (session.origin_card_id ? await getCard(session.origin_card_id) : null);
      const turn = await resolveGymCardChoice({
        originCard: origin,
        messages,
        cardId,
        intent: action.intent,
        instruction: action.instruction,
        excludedDeckFileIds,
      });
      await appendAssistant(turn);
      const completedChoice = { ...action, selectedCardId: cardId };
      await updateGymMessageMetadata(message.id, { action: completedChoice });
      setMessages((current) => current.map((item) => item.id === message.id ? { ...item, metadata: { action: completedChoice } } : item));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveAction = async (message, action) => {
    await updateGymMessageMetadata(message.id, { action });
    setMessages((current) => current.map((item) =>
      item.id === message.id ? { ...item, metadata: { action } } : item
    ));
  };

  const toggleDeleteDeck = async (message, deckId) => {
    const action = message.metadata.action;
    const selected = action.deleteDeckIds || [];
    const next = selected.includes(deckId)
      ? selected.filter((id) => id !== deckId)
      : [...selected, deckId];
    await saveAction(message, { ...action, deleteDeckIds: next });
  };

  const executeAction = async (message, { destructiveConfirmed = false } = {}) => {
    const action = message.metadata.action;
    if (!action || action.status === "done") return;
    if (["delete_deck", "delete_folder"].includes(action.type) && !destructiveConfirmed) {
      setDestructiveText("");
      setDestructiveMessage(message);
      return;
    }
    setBusy(true);
    try {
      const completedFields = {};
      if (action.type === "edit_card") {
        if (!(await getCard(action.cardId))) throw new Error("La tarjeta ya no existe.");
        await updateCardText(action.cardId, action.front, action.back);
      } else if (action.type === "create_card") {
        if (!(await getDeck(action.deckId))) throw new Error("El mazo elegido ya no existe.");
        const createdId = await createCard({
          deckId: action.deckId,
          front: action.front,
          back: action.back,
          source: action.source === "hybrid" ? "hybrid" : "manual",
          originCardId: action.source === "hybrid" ? action.originCardId || session.origin_card_id : null,
        });
        completedFields.createdCardId = createdId;
        if (action.source === "hybrid" && (action.originCardId || session.origin_card_id)) {
          await saveConnection({
            cardId: action.originCardId || session.origin_card_id,
            finalText: toPlainText(action.back),
            transcript: messages.map((item) => ({ role: item.role, text: item.text })),
            hybridCardId: createdId,
          });
        }
      } else if (action.type === "create_cards") {
        if (!(await getDeck(action.deckId))) throw new Error("El mazo elegido ya no existe.");
        completedFields.createdCardIds = [];
        for (const proposal of action.cards) {
          completedFields.createdCardIds.push(await createCard({
            deckId: action.deckId,
            front: proposal.front,
            back: proposal.back,
            source: "manual",
          }));
        }
      } else if (action.type === "create_deck") {
        if (action.folderId && !(await getFolder(action.folderId))) throw new Error("La carpeta elegida ya no existe.");
        const deckId = await createDeck(action.name);
        if (action.folderId) await setDeckFolder(deckId, action.folderId);
        completedFields.createdDeckId = deckId;
        completedFields.createdCardIds = [];
        for (const proposal of action.cards || []) {
          completedFields.createdCardIds.push(await createCard({
            deckId,
            front: proposal.front,
            back: proposal.back,
            source: "manual",
          }));
        }
      } else if (action.type === "rename_deck") {
        if (!(await getDeck(action.deckId))) throw new Error("El mazo ya no existe.");
        await renameDeck(action.deckId, action.name);
      } else if (action.type === "move_deck") {
        if (!(await getDeck(action.deckId))) throw new Error("El mazo ya no existe.");
        if (action.folderId && !(await getFolder(action.folderId))) throw new Error("La carpeta elegida ya no existe.");
        await setDeckFolder(action.deckId, action.folderId || null);
      } else if (action.type === "create_folder") {
        completedFields.createdFolderId = await createFolder(action.name);
      } else if (action.type === "rename_folder") {
        if (!(await getFolder(action.folderId))) throw new Error("La carpeta ya no existe.");
        await renameFolder(action.folderId, action.name);
      } else if (action.type === "delete_card") {
        if (!(await getCard(action.cardId))) throw new Error("La tarjeta ya no existe.");
        const ok = await confirmAsync("Eliminar esta tarjeta", "Esta acción no se puede deshacer.");
        if (!ok) return;
        await deleteCard(action.cardId);
      } else if (action.type === "delete_deck") {
        if (!(await getDeck(action.deckId))) throw new Error("El mazo ya no existe.");
        await deleteDeck(action.deckId);
      } else if (action.type === "delete_folder") {
        if (!(await getFolder(action.folderId))) throw new Error("La carpeta ya no existe.");
        const children = await listDecks();
        const childIds = new Set(children.filter((deck) => Number(deck.folder_id) === action.folderId).map((deck) => deck.id));
        const selected = (action.deleteDeckIds || []).filter((deckId) => childIds.has(deckId));
        for (const deckId of selected) await deleteDeck(deckId);
        await deleteFolder(action.folderId);
      }
      await saveAction(message, { ...action, ...completedFields, status: "done" });
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmAction = (message) => executeAction(message);

  if (!session) return <ActivityIndicator color={colors.accent} style={{ flex: 1 }} />;

  const result = () => {
    const originId = originCardId ?? session?.origin_card_id;
    return {
      chatted: messages.length > 0,
      validated: messages.some(
        (message) =>
          message.metadata?.action?.status === "done" &&
          ((message.metadata.action.type === "create_card" && message.metadata.action.source === "hybrid") ||
            (message.metadata.action.type === "edit_card" &&
              originId != null &&
              message.metadata.action.cardId === originId))
      ),
    };
  };

  const close = () => {
    if (onDone) onDone(result());
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const destructiveAction = destructiveMessage?.metadata?.action;
  const destructiveName = destructiveAction?.before?.name || "";
  const destructiveDecks = destructiveAction?.type === "delete_folder"
    ? (destructiveAction.decks || []).filter((deck) => (destructiveAction.deleteDeckIds || []).includes(deck.id))
    : [];
  const destructiveCounts = destructiveAction?.type === "delete_deck"
    ? {
        cards: destructiveAction.before?.card_count || 0,
        ideas: destructiveAction.before?.idea_count || 0,
      }
    : destructiveDecks.reduce((totals, deck) => ({
        cards: totals.cards + (deck.card_count || 0),
        ideas: totals.ideas + (deck.idea_count || 0),
      }), { cards: 0, ideas: 0 });

  const confirmDestructive = async () => {
    if (!destructiveMessage || destructiveText.trim() !== destructiveName) return;
    const message = destructiveMessage;
    setDestructiveMessage(null);
    setDestructiveText("");
    await executeAction(message, { destructiveConfirmed: true });
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior="padding"
      keyboardVerticalOffset={Platform.OS === "android" ? insets.top : 0}
    >
      <StarField />
      <View style={styles.header}>
        {!root && <Pressable accessibilityRole="button" accessibilityLabel="Cerrar Gimnasio" onPress={close} style={styles.backButton} hitSlop={8}>
          <Feather name="arrow-left" size={23} color={colors.text} />
        </Pressable>}
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}><BrainMark size={26} /><Text style={styles.title}>Gimnasio</Text></View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Ver ideas" onPress={() => router.push("/gimnasio/ideas")} style={styles.iconButton}><Feather name="zap" size={20} color={colors.text} /></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Historial de conversaciones" onPress={() => router.push("/gimnasio/historial")} style={styles.iconButton}>
          <Feather name="clock" size={20} color={colors.text} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Nueva conversación" onPress={() => router.push("/gimnasio/chat")} style={styles.iconButton}>
          <Feather name="edit-3" size={20} color={colors.text} />
        </Pressable>
      </View>
      {(card || session.origin_front) ? (
        <View style={styles.contextPill}>
          <Feather name="book-open" size={15} color="#00F2FE" />
          <Text style={styles.contextText} numberOfLines={1}>{toPlainText(card?.front || session.origin_front)}</Text>
        </View>
      ) : null}
      <View
        style={{ flex: 1, minHeight: 0 }}
        onTouchStart={collapseComposer}
        {...(Platform.OS === "web" ? { onPointerDown: collapseComposer } : {})}
      >
      <ScrollView
        ref={scrollRef}
        style={styles.chat}
        contentContainerStyle={styles.chatContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={collapseComposer}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
      >
        {messages.length === 0 && !busy ? (
          <View style={styles.emptyChat}>
            <View style={styles.emptyBrainHalo}>
              <BrainMark size={30} />
            </View>
            <Text style={styles.emptyTitle}>
              {card || session.origin_front ? "Trabajemos esta tarjeta" : "¿Qué querés explorar?"}
            </Text>
            <Text style={styles.emptySubtitle}>
              {card || session.origin_front
                ? "Los cambios en tus tarjetas se aplican cuando los confirmás."
                : "Conversá libremente, adjuntá archivos o elegí tarjetas cuando quieras."}
            </Text>
            <View style={styles.emptyPromptList}>
              {(card || session.origin_front
                ? [
                    {
                      label: "Explicame la idea central",
                      icon: "zap",
                      color: "#C9A8FF",
                      onPress: () => changeInput("Explicame la idea central de esta tarjeta con un ejemplo concreto."),
                    },
                    {
                      label: "Mejorar o sumar desplegable",
                      icon: "edit-3",
                      color: colors.accentText,
                      onPress: () => changeInput("Proponé mejorar esta tarjeta o sumar un desplegable en el dorso con un ejemplo o aclaración clave, conservando mis mnemotecnias."),
                    },
                    {
                      label: "Busquemos una conexión",
                      icon: "git-branch",
                      color: "#C9A8FF",
                      onPress: () => changeInput("Busquemos una conexión con otro concepto para crear una tarjeta idea."),
                    },
                  ]
                : [
                    {
                      label: "Referenciar tarjetas",
                      icon: "layers",
                      color: colors.accentText,
                      onPress: () => setAttachmentSheetOpen(true),
                    },
                    {
                      label: "Añadir fuente",
                      icon: "paperclip",
                      color: colors.accentText,
                      onPress: addSources,
                    },
                  ]
              ).map((item) => (
                <Pressable
                  key={item.label}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  onPress={item.onPress}
                  style={({ pressed, hovered }) => [
                    styles.emptyPromptCard,
                    hovered && styles.emptyPromptCardHover,
                    pressed && { opacity: 0.72 },
                  ]}
                >
                  <View style={styles.emptyPromptIcon}>
                    <Feather name={item.icon} size={15} color={item.color} />
                  </View>
                  <Text style={styles.emptyPromptText}>{item.label}</Text>
                  <Feather name="chevron-right" size={16} color={colors.textMuted} />
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {messages.map((message, index) => {
          const startsAssistantGroup = message.role === "assistant" && messages[index - 1]?.role !== "assistant";
          return (
            <View key={message.id} style={message.role === "user" ? styles.userWrap : styles.assistantWrap}>
              {startsAssistantGroup ? <View style={styles.avatar}><BrainMark size={32} /></View> : null}
              <View style={message.role === "user" ? styles.userMessageContent : styles.assistantMessageContent}>
                <AttachmentPills items={message.metadata?.attachments || []} />
                <SourcePills items={message.metadata?.sources || []} />
                <View style={[styles.bubble, message.role === "user" ? styles.userBubble : styles.assistantBubble]}>
                  {message.role === "assistant" ? (
                    <RichText text={message.text} style={styles.bubbleText} containerStyle={styles.richBubble} />
                  ) : (
                    <Text style={styles.bubbleText}>{message.text}</Text>
                  )}
                </View>
                <ActionPreview
                  message={message}
                  onConfirm={confirmAction}
                  onChoose={chooseCard}
                  onToggleDeleteDeck={toggleDeleteDeck}
                  busy={busy}
                />
              </View>
            </View>
          );
        })}
        {busy ? (
          <View style={styles.assistantWrap}>
            {messages[messages.length - 1]?.role !== "assistant" ? <View style={styles.avatar}><BrainMark size={32} /></View> : null}
            <View
              accessibilityRole="progressbar"
              accessibilityLabel="El Gimnasio está pensando"
              style={[styles.bubble, styles.assistantBubble, styles.busyBubble]}
            >
              <ActivityIndicator color="#42DCE7" />
            </View>
          </View>
        ) : null}
      </ScrollView>
      </View>
      <View
        style={[
          styles.footer,
          Platform.OS === "android" && {
            paddingBottom: keyboardOpen
              ? spacing.sm
              : root || onDone
                ? spacing.sm
                : Math.max(insets.bottom + spacing.xs, spacing.md),
          },
        ]}
      >
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <DeckFilePills
        items={deckContextFiles.filter((item) => !excludedDeckFileIds.includes(item.id))}
        onRemove={(id) => setExcludedDeckFileIds((current) => (current.includes(id) ? current : [...current, id]))}
      />
      <AttachmentPills
        items={attachments}
        onRemove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))}
      />
      <SourcePills
        items={sourceAttachments}
        onRemove={(index) => setSourceAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
      />
      <VoiceInput value={input} onChangeText={changeInput} disabled={busy} buttonStyle={styles.voiceButton}>
        {({ micButton, panel, active, error: voiceError }) => {
          const canSend = (Boolean(input.trim()) || attachments.length > 0 || sourceAttachments.length > 0) && !busy && !active;
          const plusButton = (
            <Pressable
              ref={addButtonRef}
              accessibilityRole="button"
              accessibilityLabel="Añadir al chat"
              onPress={() => setAddMenuOpen((value) => !value)}
              disabled={active || busy}
              style={({ pressed }) => [
                styles.attachButton,
                (active || busy) && { opacity: 0.35 },
                pressed && { opacity: 0.7 },
              ]}
              hitSlop={6}
            >
              <Feather name="plus" size={20} color={colors.text} />
            </Pressable>
          );
          const sendButton = (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Enviar mensaje"
              onPress={send}
              disabled={!canSend}
              hitSlop={4}
              style={({ pressed }) => [
                styles.send,
                !canSend && { opacity: 0.35 },
                pressed && { opacity: 0.75 },
              ]}
            >
              <Feather name="send" size={19} color="#fff" />
            </Pressable>
          );
          return (
            <View style={styles.voiceArea}>
              {voiceError ? <Text style={styles.error}>{voiceError}</Text> : null}
              <View
                dataSet={Platform.OS === "web" ? { gymComposer: "true" } : undefined}
                style={[
                  styles.composer,
                  active && styles.composerVoice,
                  !active && composerExpanded && styles.composerExpanded,
                ]}
                onBlur={
                  Platform.OS === "web"
                    ? (event) => {
                        if (!addMenuOpen && !event.currentTarget.contains(event.relatedTarget)) {
                          setComposerFocused(false);
                        }
                      }
                    : undefined
                }
              >
                {active ? (
                  panel
                ) : (
                  <>
                    {!composerExpanded ? plusButton : null}
                    <Field
                      ref={composerInputRef}
                      value={input}
                      onChangeText={changeInput}
                      accessibilityLabel="Mensaje al Gimnasio"
                      placeholder={composerExpanded ? "Escribí lo que querés trabajar…" : "Conversá…"}
                      multiline
                      editable={!active}
                      style={[
                        styles.field,
                        composerExpanded ? styles.fieldExpanded : styles.fieldCollapsed,
                        Platform.OS !== "web" && composerExpanded
                          ? { height: Math.max(44, Math.min(140, nativeInputHeight)) }
                          : null,
                      ]}
                      onFocus={() => setComposerFocused(true)}
                      onBlur={Platform.OS !== "web" ? () => setComposerFocused(false) : undefined}
                      onContentSizeChange={
                        Platform.OS !== "web"
                          ? (event) => {
                              const h = Math.ceil(event?.nativeEvent?.contentSize?.height || 44);
                              setNativeInputHeight(Math.max(44, Math.min(140, h)));
                            }
                          : undefined
                      }
                      onKeyPress={
                        Platform.OS === "web"
                          ? (event) => {
                              if (isGymSendShortcut(event.nativeEvent) && !busy && !active) {
                                event.preventDefault();
                                send();
                              }
                            }
                          : undefined
                      }
                    />
                    <View style={[styles.composerControls, composerExpanded && styles.composerFooter]}>
                      {composerExpanded ? plusButton : null}
                      <View style={styles.composerActions}>
                        {micButton}
                        {sendButton}
                      </View>
                    </View>
                  </>
                )}
              </View>
            </View>
          );
        }}
      </VoiceInput>
      </View>
      <ActionSheet
        anchorRef={addButtonRef}
        visible={addMenuOpen}
        onClose={() => setAddMenuOpen(false)}
        title="Añadir al chat"
        options={[
          { label: "Añadir fuente", icon: "paperclip", onPress: addSources },
          { label: "Referenciar tarjetas", icon: "layers", onPress: () => setAttachmentSheetOpen(true) },
        ]}
      />
      <ActionSheet
        visible={!!destructiveMessage}
        onClose={() => {
          setDestructiveMessage(null);
          setDestructiveText("");
        }}
        title="Confirmación necesaria"
      >
        <View style={styles.dangerSummary}>
          <Feather name="alert-triangle" size={20} color={colors.danger} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.previewText}>
              {destructiveAction?.type === "delete_folder"
                ? `Se borrará la carpeta y ${destructiveDecks.length} ${destructiveDecks.length === 1 ? "mazo" : "mazos"}.`
                : "Se borrará el mazo completo."}
            </Text>
            <Text style={styles.previewMuted}>
              Esto elimina {destructiveCounts.cards} tarjetas, incluidas {destructiveCounts.ideas} ideas. No se puede deshacer.
            </Text>
          </View>
        </View>
        <Text style={styles.previewMuted}>Para confirmar, escribí exactamente: <Text style={styles.confirmName}>{destructiveName}</Text></Text>
        <Field value={destructiveText} onChangeText={setDestructiveText} placeholder={destructiveName} autoCapitalize="none" />
        <Button
          label="Eliminar definitivamente"
          kind="danger"
          disabled={destructiveText.trim() !== destructiveName || busy}
          onPress={confirmDestructive}
        />
      </ActionSheet>
      <CardAttachmentSheet
        visible={attachmentSheetOpen}
        onClose={() => setAttachmentSheetOpen(false)}
        selected={attachments}
        onConfirm={setAttachments}
      />
      {onDone && !keyboardOpen ? (
        <View style={Platform.OS === "android" ? { paddingBottom: Math.max(insets.bottom, spacing.xs) } : undefined}>
          <Button
            label="Continuar el repaso"
            kind="ghost"
            onPress={close}
          />
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: spacing.sm, overflow: "hidden", backgroundColor: colors.bg },
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingTop: spacing.xs },
  backButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  title: { ...type.heading, fontSize: 21 },
  iconButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.cardBorder, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(21,21,24,0.7)" },
  contextPill: { alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: "rgba(62,99,221,0.42)", backgroundColor: "rgba(12,18,31,0.78)" },
  contextText: { ...type.small, ...font(600), color: colors.text, flexShrink: 1 },
  chat: { flex: 1 },
  chatContent: { flexGrow: 1, gap: spacing.md, paddingVertical: spacing.sm, ...(Platform.OS === "web" ? { width: '100%', maxWidth: 880, alignSelf: 'center', paddingTop: 28 } : {}) },
  emptyChat: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.lg,
    gap: 10,
  },
  emptyBrainHalo: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "rgba(70,104,232,0.10)",
    borderWidth: 1,
    borderColor: "rgba(155,180,255,0.20)",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    ...type.heading,
    fontSize: 18,
    textAlign: "center",
    marginTop: spacing.xs,
  },
  emptySubtitle: {
    ...type.small,
    fontSize: 13,
    textAlign: "center",
    maxWidth: 380,
    lineHeight: 19,
    marginBottom: spacing.xs,
  },
  emptyPromptList: {
    width: "100%",
    maxWidth: 420,
    gap: 8,
  },
  emptyPromptCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    backgroundColor: "rgba(14,17,24,0.88)",
  },
  emptyPromptCardHover: {
    backgroundColor: "rgba(22,27,38,0.94)",
    borderColor: "rgba(155,180,255,0.22)",
  },
  emptyPromptIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.04)",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyPromptText: {
    ...type.small,
    ...font(600),
    color: colors.text,
    flex: 1,
    fontSize: 13.5,
    lineHeight: 18,
  },
  assistantWrap: { alignItems: "flex-start", gap: spacing.xs, alignSelf: "stretch" },
  userWrap: { alignSelf: "stretch", alignItems: "flex-end" },
  assistantMessageContent: { width: "100%", gap: spacing.xs },
  userMessageContent: { maxWidth: "88%", gap: spacing.xs, alignItems: "stretch" },
  avatar: { width: 34, height: 34, marginLeft: 5, alignItems: "center", justifyContent: "center" },
  bubble: { paddingHorizontal: spacing.md, paddingVertical: 12, borderRadius: radius.md },
  assistantBubble: { width: "100%", paddingHorizontal: 4, paddingVertical: 4, backgroundColor: "transparent" },
  userBubble: { backgroundColor: '#13151C', borderWidth: 1, borderColor: '#20232D', borderBottomRightRadius: 5 },
  bubbleText: { ...type.body, fontSize: 15, lineHeight: 22 },
  richBubble: { gap: 7 },
  busyBubble: { width: 54, minHeight: 44, alignItems: "center", justifyContent: "center" },
  actionCard: { gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: "rgba(15,20,29,0.94)" },
  actionEyebrow: { ...type.small, ...font(700), color: colors.accentText, fontSize: 12, letterSpacing: 0.8 },
  beforeBox: { gap: 3, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: "rgba(255,255,255,0.025)" },
  proposedCard: { gap: 2, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: "rgba(255,255,255,0.025)" },
  miniLabel: { ...type.small, ...font(700), fontSize: 12, color: colors.textMuted },
  previewText: { ...type.body, ...font(600), fontSize: 14 },
  previewMuted: { ...type.small, color: colors.textMuted },
  optionRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.cardBorder },
  optionTitle: { ...type.body, ...font(600), fontSize: 14 },
  deleteChoice: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.xs },
  deleteCheck: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: colors.pillBorder, alignItems: "center", justifyContent: "center" },
  deleteCheckActive: { backgroundColor: colors.danger, borderColor: colors.danger },
  dangerSummary: { flexDirection: "row", gap: spacing.sm, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: "rgba(229,72,77,0.08)", borderWidth: 1, borderColor: "rgba(229,72,77,0.25)" },
  confirmName: { ...font(700), color: colors.text },
  error: { ...type.small, color: colors.danger },
  attachmentScroller: { flexGrow: 0, flexShrink: 0, height: 52, maxHeight: 52 },
  attachmentRow: { gap: spacing.xs, paddingHorizontal: 1, height: 52, alignItems: "center" },
  attachmentPill: { flexDirection: "row", alignItems: "center", gap: spacing.xs, width: 230, height: 48, paddingHorizontal: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: "rgba(65,190,240,0.28)", backgroundColor: "rgba(12,21,33,0.94)" },
  sourcePill: { flexDirection: "row", alignItems: "center", gap: spacing.xs, width: 230, height: 48, paddingHorizontal: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: "rgba(62,99,221,0.38)", backgroundColor: "rgba(18,24,48,0.9)" },
  attachmentCopy: { flex: 1, gap: 1 },
  attachmentTitle: { ...type.small, ...font(600), color: colors.text, fontSize: 13, lineHeight: 18 },
  attachmentDeck: { ...type.small, fontSize: 12, lineHeight: 16, color: colors.textMuted },
  footer: { gap: spacing.sm, paddingTop: spacing.xs, paddingBottom: spacing.sm, backgroundColor: 'transparent', width: '100%', ...(Platform.OS === 'web' ? { maxWidth: 880, alignSelf: 'center', marginBottom: 8 } : {}) },
  voiceArea: { gap: spacing.xs },
  composer: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 52, width: '100%', alignSelf: 'center', paddingHorizontal: 8, paddingVertical: 6, borderRadius: 26, borderWidth: 1, borderColor: '#1E2028', backgroundColor: '#101115' },
  composerVoice: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 24, borderColor: "rgba(128,154,210,0.3)", backgroundColor: "#0E121C" },
  composerExpanded: { flexDirection: "column", alignItems: "stretch", gap: spacing.sm, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8, borderRadius: 24, borderColor: "rgba(128,154,210,0.28)" },
  composerControls: { flexDirection: "row", alignItems: "center", gap: 6 },
  composerFooter: { justifyContent: "space-between" },
  composerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  attachButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  voiceButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 0, backgroundColor: 'transparent' },
  field: { borderWidth: 0, backgroundColor: "transparent", paddingVertical: 6, paddingHorizontal: 4, ...(Platform.OS === 'web' ? { outlineStyle: 'none', boxShadow: 'none' } : {}) },
  fieldCollapsed: { flex: 1, height: 44, minHeight: 44, maxHeight: 44 },
  fieldExpanded: { width: "100%", minHeight: 44, maxHeight: 220, paddingHorizontal: 0, paddingVertical: 4, textAlignVertical: "top" },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#25304A', alignItems: "center", justifyContent: "center" },
});
