<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import BaseBadge from '@/components/ui/BaseBadge.vue';
import { formatMinorAmount } from '@/utils/money';
import type { UserSubscriptionPlan } from '@/types';

const props = defineProps<{
  plans: UserSubscriptionPlan[];
  modelValue: string;
  /** The plan the user is currently subscribed to, if any. */
  currentPlanId: string | null;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const { t } = useI18n();

function formatPrice(amount: string, currency: string): string {
  return formatMinorAmount(Number(amount), currency, { minimumFractionDigits: 2 });
}

function isFreePlan(plan: UserSubscriptionPlan): boolean {
  return !plan.prices.some(
    (p) => p.billingType === 'fixed' && p.interval !== 'one_time' && Number(p.amount) > 0,
  );
}

function priceLabel(price: UserSubscriptionPlan['prices'][number]): string {
  const amount = formatPrice(price.amount, price.currency);
  if (price.billingType === 'metered') return `${amount} / ${price.unit ?? ''}`;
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
  <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="radiogroup" :aria-label="t('appDetail.subscriptionPlan')">
    <button
      v-for="plan in plans"
      :key="plan.id"
      type="button"
      role="radio"
      :aria-checked="modelValue === plan.id ? 'true' : 'false'"
      :class="[
        'flex h-full flex-col rounded-2xl border p-4 text-left transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/60',
        modelValue === plan.id
          ? 'border-primary-500/40 bg-primary-600/10 ring-2 ring-primary-500/60'
          : 'border-surface-700/40 bg-surface-900/60 hover:border-surface-600 hover:bg-surface-800/60',
      ]"
      @click="select(plan.id)"
    >
      <div class="flex items-start justify-between gap-2">
        <p class="text-sm font-semibold text-surface-200 capitalize">{{ plan.name }}</p>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <BaseBadge v-if="plan.isDefault" variant="primary" size="sm">default</BaseBadge>
          <BaseBadge v-if="currentPlanId === plan.id" variant="success" size="sm">{{ t('profile.planCurrent') }}</BaseBadge>
        </div>
      </div>
      <p v-if="plan.description" class="mt-1 text-xs text-surface-500">{{ plan.description }}</p>

      <div v-if="Object.keys(plan.features).length" class="mt-3 flex flex-wrap gap-1.5">
        <div
          v-for="(value, key) in plan.features"
          :key="key"
          class="flex items-center gap-1.5 rounded-lg border border-surface-700/30 bg-surface-800/60 px-2 py-1 text-[11px]"
        >
          <span class="font-mono text-surface-500">{{ key }}</span>
          <BaseBadge v-if="typeof value === 'boolean'" :variant="value ? 'success' : 'neutral'" size="sm">
            {{ value ? t('common.enabled') : t('common.disabled') }}
          </BaseBadge>
          <span v-else class="font-semibold text-surface-100">{{ featureValue(value) }}</span>
        </div>
      </div>

      <div class="mt-auto space-y-1.5 border-t border-surface-800/40 pt-3">
        <p v-if="isFreePlan(plan) && !plan.prices.length" class="text-sm font-semibold text-surface-100">{{ t('profile.planFree') }}</p>
        <div v-for="price in plan.prices" :key="price.id ?? `${price.billingType}-${price.interval}-${price.amount}`" class="flex items-center justify-between gap-2 text-xs">
          <span class="flex items-center gap-1.5">
            <span class="text-surface-300">{{ price.name }}</span>
            <BaseBadge v-if="price.billingType === 'metered'" variant="warning" size="sm">{{ t('appDetail.metered') }}</BaseBadge>
          </span>
          <span class="flex shrink-0 items-center gap-1.5">
            <span class="font-semibold tabular-nums text-surface-100">{{ priceLabel(price) }}</span>
            <BaseBadge v-if="price.stripePriceId" variant="success" size="sm">Stripe</BaseBadge>
          </span>
        </div>
        <p v-if="isFreePlan(plan) && plan.prices.length" class="text-xs font-medium text-surface-400">{{ t('profile.planFree') }}</p>
      </div>
    </button>
  </div>
</template>
