<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { ExternalLink, Receipt, RefreshCw } from '@lucide/vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import InvoicesPanel from '@/components/profile/InvoicesPanel.vue';
import AutoTopupModal from '@/components/wallet/AutoTopupModal.vue';
import AutoTopupSummary from '@/components/wallet/AutoTopupSummary.vue';
import SavedCardPanel from '@/components/wallet/SavedCardPanel.vue';
import TopupAmountPicker from '@/components/wallet/TopupAmountPicker.vue';
import WalletBalanceCard from '@/components/wallet/WalletBalanceCard.vue';
import WalletSpendCard from '@/components/wallet/WalletSpendCard.vue';
import WalletDailyTable from '@/components/wallet/WalletDailyTable.vue';
import StripeLogo from '@/components/ui/StripeLogo.vue';
import { createCheckout, getAutoTopup, getMySpendStats, getMyWallet, getTopupOptions, setAutoTopup } from '@/api/wallet';
import { createBillingPortalUrl } from '@/api/billing';
import { useMoney } from '@/composables/useMoney';
import { useToast } from '@/composables/useToast';
import { useRealtimeEvents } from '@/composables/useRealtimeEvents';
import { useWalletData } from '@/composables/useWalletData';
import { eurToCents } from '@/utils/money';
import type { AutoTopup, TopupOptions } from '@/types/wallet';

defineProps<{
  /** Stripe is configured for this deployment: show the Billing Portal button. */
  stripeConfigured?: boolean;
}>();

const { t } = useI18n();
const { fmt } = useMoney();
const toast = useToast();
const route = useRoute();
const router = useRouter();

const { account, stats, loading, error, refresh: refreshWallet } = useWalletData({
  getAccount: getMyWallet,
  getStats: getMySpendStats,
}, 30);

const autoTopup = ref<AutoTopup | null>(null);
const showAutoTopup = ref(false);
const autoTopupBusy = ref(false);

async function loadAutoTopup(): Promise<void> {
  try {
    autoTopup.value = await getAutoTopup();
  } catch {
    // The wallet itself still shows; the option just stays unavailable.
  }
}

async function refresh(): Promise<void> {
  await Promise.all([refreshWallet(), loadAutoTopup()]);
}

const options = ref<TopupOptions | null>(null);
const amount = ref('10');
const amountError = ref('');
const redirecting = ref(false);
const showInvoices = ref(false);
const creditTab = ref<'overview' | 'consumption'>('overview');
const portalRedirecting = ref(false);

const cents = computed(() => eurToCents(amount.value));
const inRange = computed(() =>
  options.value !== null && cents.value !== null &&
  cents.value >= options.value.minCents && cents.value <= options.value.maxCents,
);
const rangeLabel = computed(() => ({
  min: options.value ? fmt(BigInt(options.value.minCents) * 10_000n) : '',
  max: options.value ? fmt(BigInt(options.value.maxCents) * 10_000n) : '',
}));

const showAutoTopupSection = computed(() =>
  options.value?.enabled === true && account.value !== null && !account.value.isUnlimited,
);

async function saveAutoTopup(amountCents: number | null): Promise<void> {
  autoTopupBusy.value = true;
  try {
    const result = await setAutoTopup(amountCents);
    if (result.setupUrl) {
      window.location.assign(result.setupUrl);
      return;
    }
    autoTopup.value = result.autoTopup;
    showAutoTopup.value = false;
    toast.success(t(amountCents === null ? 'wallet.autoTopup.turnedOff' : 'wallet.autoTopup.turnedOn'));
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('wallet.autoTopup.error'));
  } finally {
    autoTopupBusy.value = false;
  }
}

watch(amount, () => {
  amountError.value = '';
});

async function startCheckout(): Promise<void> {
  if (!inRange.value || cents.value === null) {
    amountError.value = t('wallet.topup.invalidAmount', rangeLabel.value);
    return;
  }
  amountError.value = '';
  redirecting.value = true;
  try {
    const { url } = await createCheckout(cents.value);
    window.location.assign(url);
  } catch (err) {
    redirecting.value = false;
    toast.error(err instanceof Error ? err.message : t('wallet.topup.error'));
  }
}

async function openBillingPortal(): Promise<void> {
  portalRedirecting.value = true;
  try {
    const { url } = await createBillingPortalUrl();
    window.location.assign(url);
  } catch (err) {
    portalRedirecting.value = false;
    toast.error(err instanceof Error ? err.message : t('wallet.manageOnStripeError'));
  }
}

// The webhook that credits a top-up or enables auto top-up lands after the
// return: the wallet announces each change, so the panel re-reads on that signal.
const events = useRealtimeEvents({ 'wallet.changed': () => void refresh() }, { onResync: () => void refresh() });

onMounted(async () => {
  const outcome = route.query.topup;
  const autoOutcome = route.query.autotopup;
  const cardOutcome = route.query.card;
  if (outcome === 'success') {
    toast.success(t('wallet.topup.success'));
  } else if (outcome === 'cancelled') {
    toast.info(t('wallet.topup.cancelled'));
  }
  if (autoOutcome === 'success') {
    toast.success(t('wallet.autoTopup.savedCard'));
  } else if (autoOutcome === 'cancelled') {
    toast.info(t('wallet.autoTopup.cancelled'));
  }
  if (cardOutcome === 'success') {
    toast.success(t('wallet.card.saved'));
  } else if (cardOutcome === 'cancelled') {
    toast.info(t('wallet.card.cancelled'));
  }
  if (outcome !== undefined || autoOutcome !== undefined || cardOutcome !== undefined) {
    // Drop the markers so a reload does not replay the message.
    const { topup: _topup, autotopup: _autotopup, card: _card, ...rest } = route.query;
    await router.replace({ query: rest });
  }
  await Promise.all([refresh(), getTopupOptions().then((o) => { options.value = o; }).catch(() => {
    options.value = { enabled: false, currency: 'eur', minCents: 0, maxCents: 0, autoTopupTermsUrl: null };
  })]);
});

onUnmounted(() => {
  events.close();
});
</script>

<template>
  <div class="space-y-5" data-testid="wallet-panel">
    <div v-if="error && !account" class="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <p class="text-sm text-red-300">{{ t('wallet.loadError') }}</p>
      <BaseButton variant="outline" size="sm" @click="refresh">{{ t('wallet.refresh') }}</BaseButton>
    </div>

    <!-- Sub-tab toggle: overview (balance + credit) first, consumption details after -->
    <div class="grid grid-cols-2 gap-1 p-1 bg-surface-900/60 rounded-xl border border-surface-700/40 sm:flex sm:w-fit">
      <button
        type="button"
        :class="[
          'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-150',
          creditTab === 'overview'
            ? 'bg-primary-600/20 text-primary-300 shadow-sm'
            : 'text-surface-400 hover:text-surface-200 hover:bg-surface-800/60',
        ]"
        @click="creditTab = 'overview'"
      >
        {{ t('wallet.subtabs.overview') }}
      </button>
      <button
        type="button"
        :class="[
          'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-150',
          creditTab === 'consumption'
            ? 'bg-primary-600/20 text-primary-300 shadow-sm'
            : 'text-surface-400 hover:text-surface-200 hover:bg-surface-800/60',
        ]"
        @click="creditTab = 'consumption'"
      >
        {{ t('wallet.subtabs.consumption') }}
      </button>
    </div>

    <template v-if="creditTab === 'overview'">
      <div class="grid lg:grid-cols-2 gap-5">
        <WalletBalanceCard :account="account" :loading="loading">
          <template #actions>
            <BaseButton variant="ghost" size="sm" @click="refresh">
              <RefreshCw class="w-3.5 h-3.5" /> {{ t('wallet.refresh') }}
            </BaseButton>
            <BaseButton variant="ghost" size="sm" @click="showInvoices = true">
              <Receipt class="w-3.5 h-3.5" /> {{ t('wallet.invoices') }}
            </BaseButton>
          </template>
          <template v-if="showAutoTopupSection" #footer>
            <AutoTopupSummary
              :auto-topup="autoTopup"
              :busy="autoTopupBusy"
              @configure="showAutoTopup = true"
              @disable="saveAutoTopup(null)"
            />
          </template>
        </WalletBalanceCard>

        <div class="rounded-2xl bg-surface-900/60 border border-surface-700/40 p-4 sm:p-6" data-testid="wallet-topup">
          <h3 class="text-xs font-semibold text-surface-400 uppercase tracking-wide mb-4">{{ t('wallet.topup.title') }}</h3>

          <template v-if="options?.enabled">
            <TopupAmountPicker v-model="amount" :options="options" :error="amountError" />
            <BaseButton class="mt-4 w-full" :loading="redirecting" :disabled="!inRange" @click="startCheckout">
              {{ redirecting ? t('wallet.topup.redirecting') : t('wallet.topup.buy') }}
            </BaseButton>
            <p class="mt-3 text-xs text-surface-500">{{ t('wallet.topup.localCurrency') }}</p>
          </template>

          <template v-else-if="options">
            <p class="text-sm font-medium text-surface-200">{{ t('wallet.topup.unavailableTitle') }}</p>
            <p class="mt-1 text-sm text-surface-400">{{ t('wallet.topup.unavailableBody') }}</p>
          </template>

          <div v-else class="h-24 bg-gradient-to-r from-surface-800 via-surface-700 to-surface-800 bg-[length:200%_100%] animate-shimmer rounded-xl" />

          <SavedCardPanel embedded />
        </div>
      </div>

      <div
        v-if="stripeConfigured"
        class="rounded-2xl bg-surface-900/60 border border-surface-700/40 p-4 sm:p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
        data-testid="stripe-portal"
      >
        <div class="flex items-center gap-4 min-w-0">
          <StripeLogo class="h-6 w-14 shrink-0" />
          <div class="min-w-0">
            <p class="text-sm font-medium text-surface-200">{{ t('wallet.manageOnStripe') }}</p>
            <p class="text-xs text-surface-500 mt-0.5">{{ t('wallet.manageOnStripeHint') }}</p>
          </div>
        </div>
        <BaseButton variant="outline" size="sm" class="shrink-0" :loading="portalRedirecting" @click="openBillingPortal">
          <ExternalLink class="w-3.5 h-3.5" /> {{ t('wallet.manageOnStripeAction') }}
        </BaseButton>
      </div>
    </template>

    <template v-else>
      <WalletSpendCard :stats="stats" :loading="loading" />

      <div class="rounded-2xl bg-surface-900/60 border border-surface-700/40 overflow-hidden">
        <div class="px-5 py-4 border-b border-surface-700/40">
          <h3 class="text-xs font-semibold text-surface-400 uppercase tracking-wide">{{ t('wallet.daily.title') }}</h3>
        </div>
        <WalletDailyTable :daily="stats?.daily ?? []" :loading="loading" />
      </div>
    </template>

    <BaseModal :open="showInvoices" :title="t('profile.billingPanel.invoicesTitle')" size="xl" @close="showInvoices = false">
      <InvoicesPanel />
    </BaseModal>

    <AutoTopupModal
      v-if="options?.enabled"
      :open="showAutoTopup"
      :options="options"
      :current="autoTopup"
      :saving="autoTopupBusy"
      @close="showAutoTopup = false"
      @submit="saveAutoTopup"
    />
  </div>
</template>
