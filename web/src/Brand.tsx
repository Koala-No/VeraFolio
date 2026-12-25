import { backToHome } from './studyNavigation'
import { Link, useRouter } from '@tanstack/react-router'
import { useLanguage } from './language'

export function Brand({ back, onClick }: { back?: boolean; onClick?: () => void }) {
  const { ui, t } = useLanguage()
  const router = useRouter()
  const label = t('返回首页', 'Back to home')
  return <Link to="/" search={{}} className={back ? 'vf-to-home' : 'om-brand-link'}
    onClick={event => {
      onClick?.()
      if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (backToHome(router.history)) event.preventDefault()
    }} aria-label={back ? label : 'VeraFolio'} title={label}>
    <span className="om-brand">
      <img src={import.meta.env.BASE_URL + 'brand/color-logo.svg'} alt="" width="32" height="32" />
      <span className="om-word">
        <img src={import.meta.env.BASE_URL + 'brand/topbar-word.svg'} alt="VeraFolio" width="90" height="29" />
        <img src={import.meta.env.BASE_URL + 'brand/dark-word.svg'} alt="VeraFolio" width="120" height="29" />
      </span>
      {ui === 'zh-CN' && <span>知隅</span>}
    </span>
    {back && <span>{label}</span>}
  </Link>
}
