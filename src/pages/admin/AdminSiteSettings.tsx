import { useTranslation } from 'react-i18next'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import AdminSiteAccess from './AdminSiteAccess'
import AdminAnnouncement from './AdminAnnouncement'
import AdminNotifications from './AdminNotifications'

export default function AdminSiteSettings() {
  const { t } = useTranslation('admin')
  return (
    <div>
      {/* The tab row already names this page; keep the h1 for assistive tech
          and let the three parts' own headings lead visually. */}
      <AdminPageHeader title={t('siteAccess.groupTitle')} className="sr-only" />
      {/* Each part ends with its own save row. Padding (not margins) on both
          sides keeps every divider centred between two parts instead of
          sitting flush under the previous part's save button. */}
      <div className="mt-1 divide-y divide-[var(--color-border-subtle)] [&>section]:py-10 [&>section:first-child]:pt-0 [&>section:last-child]:pb-0">
        <section aria-label={t('siteAccess.title')}><AdminSiteAccess embedded /></section>
        <section aria-label={t('announcement.title')}><AdminAnnouncement embedded /></section>
        <section aria-label={t('notifications.title')}><AdminNotifications embedded /></section>
      </div>
    </div>
  )
}
