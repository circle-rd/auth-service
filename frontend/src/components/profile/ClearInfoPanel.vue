<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Eraser } from '@lucide/vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import { updateMyProfile } from '@/api/users';
import { useAuthStore } from '@/stores/auth';
import { useToast } from '@/composables/useToast';

const emit = defineEmits<{ cleared: [] }>();

const { t } = useI18n();
const auth = useAuthStore();
const toast = useToast();

const showModal = ref(false);
const busy = ref(false);

const CONSEQUENCES = [
  'profile.clearInfo.consequences.details',
  'profile.clearInfo.consequences.oidc',
  'profile.clearInfo.consequences.avatar',
] as const;

async function confirmClear(): Promise<void> {
  busy.value = true;
  try {
    await updateMyProfile({
      firstName: null,
      lastName: null,
      username: null,
      phone: null,
      company: null,
      position: null,
      address: null,
      postalCode: null,
      city: null,
      region: null,
      country: null,
      middleName: null,
      profileUrl: null,
      website: null,
      gender: null,
      birthdate: null,
      zoneinfo: null,
      locale: null,
      image: null,
    });
  } catch (err) {
    busy.value = false;
    toast.error(err instanceof Error ? err.message : t('profile.clearInfo.error'));
    return;
  }
  await auth.fetchSession();
  busy.value = false;
  showModal.value = false;
  toast.success(t('profile.clearInfo.success'));
  emit('cleared');
}
</script>

<template>
  <div class="rounded-2xl border border-red-500/30 bg-red-500/5 p-4 sm:p-6" data-testid="clear-info">
    <h3 class="text-xs font-semibold text-red-300 uppercase tracking-wide">{{ t('profile.clearInfo.title') }}</h3>
    <p class="mt-2 text-sm text-surface-300">{{ t('profile.clearInfo.description') }}</p>
    <ul class="mt-3 space-y-1.5 text-xs text-surface-400 list-disc pl-5">
      <li v-for="key in CONSEQUENCES" :key="key">{{ t(key) }}</li>
    </ul>
    <p class="mt-3 text-xs text-surface-500">{{ t('profile.clearInfo.keepNote') }}</p>
    <BaseButton variant="danger-outline" size="sm" class="mt-5" @click="showModal = true">
      <Eraser class="w-3.5 h-3.5" /> {{ t('profile.clearInfo.open') }}
    </BaseButton>

    <BaseModal :open="showModal" :title="t('profile.clearInfo.modalTitle')" @close="showModal = false">
      <p class="text-sm text-surface-300">{{ t('profile.clearInfo.confirmBody') }}</p>
      <template #footer>
        <BaseButton variant="ghost" @click="showModal = false">{{ t('common.cancel') }}</BaseButton>
        <BaseButton variant="danger" :loading="busy" @click="confirmClear">
          {{ t('profile.clearInfo.confirm') }}
        </BaseButton>
      </template>
    </BaseModal>
  </div>
</template>
