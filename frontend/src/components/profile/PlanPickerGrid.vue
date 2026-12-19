<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import BaseBadge from '@/components/ui/BaseBadge.vue';
import { formatMinorAmount } from '@/utils/money';
import type { UserSubscriptionPlan } from '@/types';

defineProps<{
  plans: UserSubscriptionPlan[];
  modelValue: string;
  /** The plan the user is currently subscribed to, if any. */
  currentPlanId: string | null;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const { t, locale } = useI18n();

function formatPrice(amount: string, currency: string): string {
  return formatMinorAmount(Number(amount), currency, { locale: locale.value, minimumFractionDigits: 2 });
}

function priceLabel(price: UserSubscriptionPlan['prices'][number]): string {
  const amount = formatPrice(price.amount, price.currency);
  if (price.billingType === 'metered') return `${amount} / ${price.unit ?? ''}`;
  if (price.interval === 'one_time') return `${amount} · ${t('appDetail.one_time')}`;
  return `${amount} / ${price.interval}`;
}

function featureValue(value: unknown): string {
  return String(value);
}

function select(planId: string) {
  emit('update:modelValue', planId);
}
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" :aria-label="t('appDetail.subscriptionPlan')">
    <button
      v-for="plan in plans"
      :key="plan.id"
      type="button"
      role="radio"
      :aria-checked="modelValue === plan.id ? 'true' : 'false'"
      :class="[
        'flex h-full min-w-0 flex-col rounded-2xl border p-4 text-left transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/60',
        modelValue === plan.id
          ? 'border-primary-500/40 bg-primary-600/10 ring-2 ring-primary-500/60'
          : 'border-surface-700/40 bg-surface-900/60 hover:border-surface-600 hover:bg-surface-800/60',
      ]"
      @click="select(plan.id)"
    >
      <div class="flex flex-wrap items-start justify-between gap-2">
        <p class="min-w-0 break-words text-sm font-semibold text-surface-200 capitalize">{{ plan.name }}</p>
        <div class="flex flex-wrap items-center gap-1.5">
          <BaseBadge v-if="plan.isDefault" variant="primary" size="sm">{{ t('appDetail.defaultBadge') }}</BaseBadge>
          <BaseBadge v-if="currentPlanId === plan.id" variant="success" size="sm">{{ t('profile.planCurrent') }}</BaseBadge>
        </div>
      </div>
      <p v-if="plan.description" class="mt-1 text-xs text-surface-500">{{ plan.description }}</p>

      <div v-if="Object.keys(plan.features).length" class="mt-3 flex flex-wrap gap-1.5">
        <div
          v-for="(value, key) in plan.features"
          :key="key"
          class="flex max-w-full items-center gap-1.5 rounded-lg border border-surface-700/30 bg-surface-800/60 px-2 py-1 text-[11px]"
        >
          <span class="max-w-32 truncate font-mono text-surface-500" :title="String(key)">{{ key }}</span>
          <BaseBadge v-if="typeof value === 'boolean'" :variant="value ? 'success' : 'neutral'" size="sm">
            {{ value ? t('common.enabled') : t('common.disabled') }}
          </BaseBadge>
          <span v-else class="min-w-0 break-words font-semibold text-surface-100">{{ featureValue(value) }}</span>
        </div>
      </div>

      <div class="mt-auto space-y-2 border-t border-surface-800/40 pt-3">
        <p v-if="!plan.prices.length" class="text-sm font-semibold text-surface-100">{{ t('profile.planFree') }}</p>
        <div v-for="price in plan.prices" :key="price.id" class="rounded-lg bg-surface-800/40 px-2.5 py-2">
          <div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <span class="min-w-0 break-words text-xs text-surface-400">{{ price.name }}</span>
            <span class="text-xs font-semibold tabular-nums text-surface-100">{{ priceLabel(price) }}</span>
          </div>
          <div v-if="price.billingType === 'metered' || price.stripePriceId" class="mt-1.5 flex flex-wrap gap-1.5">
            <BaseBadge v-if="price.billingType === 'metered'" variant="warning" size="sm">{{ t('appDetail.metered') }}</BaseBadge>
            <BaseBadge v-if="price.stripePriceId" variant="success" size="sm">Stripe</BaseBadge>
          </div>
        </div>
      </div>
    </button>
  </div>
</template>
