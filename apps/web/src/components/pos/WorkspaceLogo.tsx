import logo from '../../../public/icons/pos-192.png';

export default function WorkspaceLogo({ className = 'brand-mark' }: { className?: string }) {
  return <img className={className} src={logo.src} width={40} height={40} alt="" style={{flexShrink: 0, objectFit: 'contain'}} />;
}
