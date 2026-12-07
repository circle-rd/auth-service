<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { CreditCard } from '@lucide/vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { createCardValidation, getSavedCard } from '@/api/wallet';
import { useToast } from '@/composables/useToast';
import { useRealtimeEvents } from '@/composables/useRealtimeEvents';
import type { SavedCardState } from '@/types/wallet';

const { t } = useI18n();
const toast = useToast();

const state = ref<SavedCardState | null>(null);
const loadFailed = ref(false);
const redirecting = ref(false);

const BRAND_LABELS: Record<string, string> = {
  visa: 'VISA',
  mastercard: 'Mastercard',
  amex: 'American Express',
  cartes_bancaires: 'CB',
  discover: 'Discover',
  jcb: 'JCB',
  unionpay: 'UnionPay',
};

const brandLabel = computed(() => {
  const brand = state.value?.card?.brand;
  return brand ? (BRAND_LABELS[brand] ?? brand) : '';
});

const expiry = computed(() => {
  const card = state.value?.card;
  if (!card) return '';
  return `${String(card.expMonth).padStart(2, '0')}/${String(card.expYear).slice(-2)}`;
});

async function load(): Promise<void> {
  try {
    state.value = await getSavedCard();
    loadFailed.value = false;
  } catch (err) {
    loadFailed.value = true;
    toast.error(err instanceof Error ? err.message : t('wallet.card.loadError'));
  }
}

async function startValidation(): Promise<void> {
  redirecting.value = true;
  try {
    const { url } = await createCardValidation();
    window.location.assign(url);
  } catch (err) {
    redirecting.value = false;
    toast.error(err instanceof Error ? err.message : t('wallet.card.error'));
  }
}

// The card is saved by the webhook after the Stripe redirect: re-read on the wallet signal.
const events = useRealtimeEvents({ 'wallet.changed': () => void load() }, { onResync: () => void load() });

onMounted(load);
onUnmounted(() => {
  events.close();
});
</script>

<template>
  <div class="rounded-2xl bg-surface-900/60 border border-surface-700/40 p-4 sm:p-6" data-testid="wallet-card">
    <h3 class="text-xs font-semibold text-surface-400 uppercase tracking-wide mb-4">{{ t('wallet.card.title') }}</h3>

    <template v-if="state?.card">
      <div class="flex items-center gap-4">
        <span class="inline-flex items-center justify-center min-w-14 h-9 px-2 rounded-md bg-surface-800 border border-surface-700 text-xs font-bold text-surface-100" data-testid="wallet-card-brand">
          {{ brandLabel }}
        </span>
        <div>
          <p class="text-sm font-medium text-surface-100" data-testid="wallet-card-number">•••• •••• •••• {{ state.card.last4 }}</p>
          <p class="text-xs text-surface-500">{{ t('wallet.card.expires', { date: expiry }) }}</p>
        </div>
      </div>
      <p class="mt-3 text-xs text-surface-500">{{ t('wallet.card.replaceHint') }}</p>
      <BaseButton variant="outline" size="sm" class="mt-4" :loading="redirecting" @click="startValidation">
        {{ t('wallet.card.replace') }}
      </BaseButton>
    </template>

    <template v-else-if="state?.available">
      <div class="flex items-center gap-3">
        <CreditCard class="w-5 h-5 text-surface-500" />
        <p class="text-sm text-surface-300">{{ t('wallet.card.none') }}</p>
      </div>
      <p class="mt-2 text-xs text-surface-500">{{ t('wallet.card.validateHint') }}</p>
      <BaseButton class="mt-4" :loading="redirecting" @click="startValidation">
        {{ t('wallet.card.validate') }}
      </BaseButton>
    </template>

    <template v-else-if="state">
      <p class="text-sm text-surface-400">{{ t('wallet.card.unavailable') }}</p>
    </template>

    <p v-else-if="loadFailed" class="text-sm text-red-300">{{ t('wallet.card.loadError') }}</p>
    <div v-else class="h-16 bg-gradient-to-r from-surface-800 via-surface-700 to-surface-800 bg-[length:200%_100%] animate-shimmer rounded-xl" />
  </div>
</template>
