export default function SalesPartnerCodeField({ field, value, onChange }: {
  field: 'installerCode' | 'referralCode';
  value?: string;
  onChange?: (code: string) => void;
}) {
  const installer = field === 'installerCode';
  const hint = `${field}-hint`;
  return <div className="field">
    <label htmlFor={field}>{installer ? 'Installer code' : 'Partner referral code'} <span className="muted">(optional)</span></label>
    <input className="input" id={field} name={field} maxLength={24}
      autoComplete="off" autoCapitalize="characters" spellCheck={false}
      aria-describedby={hint} placeholder="Starts with SP-" value={value}
      onChange={onChange ? event => onChange(event.currentTarget.value) : undefined} />
    <small id={hint}>{installer ? 'Enter the code your Sales Partner gave you.' : 'If another Sales Partner invited you, enter their code.'}</small>
  </div>;
}
