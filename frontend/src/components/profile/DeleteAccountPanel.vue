<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { Trash2 } from '@lucide/vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import { deleteMyAccount } from '@/api/account';
import { useAuthStore } from '@/stores/auth';
import { useToast } from '@/composables/useToast';

const { t } = useI18n();
const auth = useAuthStore();
const router = useRouter();
const toast = useToast();

const showModal = ref(false);
const password = ref('');
const totpCode = ref('');
const busy = ref(false);

const CONSEQUENCES = [
  'profile.deleteAccount.consequences.access',
  'profile.deleteAccount.consequences.organizations',
  'profile.deleteAccount.consequences.subscriptions',
  'profile.deleteAccount.consequences.credit',
  'profile.deleteAccount.consequences.records',
] as const;

function openModal(): void {
  password.value = '';
  totpCode.value = '';
  showModal.value = true;
}

async function confirmDeletion(): Promise<void> {
  busy.value = true;
  try {
    await deleteMyAccount({
      ...(password.value ? { password: password.value } : {}),
      ...(totpCode.value ? { totpCode: totpCode.value } : {}),
    });
  } catch (err) {
    busy.value = false;
    toast.error(err instanceof Error ? err.message : t('profile.deleteAccount.error'));
    return;
  }
  await auth.logout();
  await router.push('/auth');
}
</script>

<template>
  <div class="rounded-2xl border border-red-500/30 bg-red-500/5 p-4 sm:p-6" data-testid="delete-account">
    <h3 class="text-xs font-semibold text-red-300 uppercase tracking-wide">{{ t('profile.deleteAccount.title') }}</h3>
    <p class="mt-2 text-sm text-surface-300">{{ t('profile.deleteAccount.description') }}</p>
    <ul class="mt-3 space-y-1.5 text-xs text-surface-400 list-disc pl-5">
      <li v-for="key in CONSEQUENCES" :key="key">{{ t(key) }}</li>
    </ul>
    <BaseButton variant="danger-outline" size="sm" class="mt-5" @click="openModal">
      <Trash2 class="w-3.5 h-3.5" /> {{ t('profile.deleteAccount.open') }}
    </BaseButton>

    <BaseModal :open="showModal" :title="t('profile.deleteAccount.modalTitle')" @close="showModal = false">
      <div class="space-y-4">
        <p class="text-sm font-medium text-red-300">{{ t('profile.deleteAccount.irreversible') }}</p>
        <BaseInput v-model="password" type="password" autocomplete="current-password" :label="t('profile.deleteAccount.password')" :hint="t('profile.deleteAccount.passwordHint')" />
        <BaseInput v-model="totpCode" inputmode="numeric" autocomplete="one-time-code" :label="t('profile.deleteAccount.totp')" :hint="t('profile.deleteAccount.totpHint')" />
      </div>
      <template #footer>
        <BaseButton variant="ghost" @click="showModal = false">{{ t('common.cancel') }}</BaseButton>
        <BaseButton variant="danger" :loading="busy" @click="confirmDeletion">
          {{ t('profile.deleteAccount.confirm') }}
        </BaseButton>
      </template>
    </BaseModal>
  </div>
</template>
