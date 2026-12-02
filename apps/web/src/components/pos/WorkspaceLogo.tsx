import logo from '../../../public/icons/pos-192.png';

export default function WorkspaceLogo() {
  return <img className="brand-mark" src={logo.src} width={40} height={40} alt="" style={{flexShrink: 0, objectFit: 'contain'}} />;
}
