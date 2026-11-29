import { describe, expect, test } from 'claude-code/testing'

import { MASQUE, MOTIFS_SECRETS, masqueSecrets } from '../hooks/secrets'

// Les secrets de test sont assemblés en morceaux : aucun ne ressemble à une vraie clé dans le dépôt.
const cat = (...p: string[]) => p.join('')

describe('masqueSecrets : un test par motif', () => {
  test('clé Anthropic sk-ant-', () => {
    expect(masqueSecrets('clé ' + cat('sk-ant-', 'api03-AbCdEf123456_xyz') + ' fin')).toBe('clé [masqué] fin')
  })
  test('clé secrète Supabase sb_secret_', () => {
    expect(masqueSecrets('SUPABASE=' + cat('sb_secret_', 'AbCdEf1234567890'))).toBe('SUPABASE=[masqué]')
  })
  test('jeton Supabase sbp_', () => {
    expect(masqueSecrets(cat('sbp_', '0123456789abcdef0123456789abcdef01234567') + ' ok')).toBe('[masqué] ok')
  })
  test('JWT eyJ… (trois parties)', () => {
    const jwt = cat('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')
    expect(masqueSecrets('Bearer ' + jwt + ' fin')).toBe('Bearer [masqué] fin')
  })
  test('jetons GitHub gh[pousr]_ et github_pat_', () => {
    for (const p of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) expect(masqueSecrets(cat(p, 'abcdefghijklmnopqrstuvwxyz0123456789'))).toBe(MASQUE)
    expect(masqueSecrets(cat('github_pat_', '11ABCDEFG0123456789_abcdefghij'))).toBe(MASQUE)
  })
  test('clé AWS AKIA…', () => {
    expect(masqueSecrets('id ' + cat('AKIA', 'IOSFODNN7EXAMPLE') + '.')).toBe('id [masqué].')
  })
  test('bloc de clé privée, fermé ou non', () => {
    const bloc = cat('-----BEGIN ', 'RSA PRIVATE KEY-----\nMIIabc\nxyz\n-----END RSA ', 'PRIVATE KEY-----')
    expect(masqueSecrets('avant\n' + bloc + '\naprès')).toBe('avant\n[masqué]\naprès')
    expect(masqueSecrets(cat('-----BEGIN ', 'OPENSSH PRIVATE KEY-----\nMIIabc'))).toBe(MASQUE)
  })
  test('password, mot de passe, mdp, token, secret, api_key = valeur : la valeur est masquée, l’annonce reste', () => {
    expect(masqueSecrets('password = hunter2')).toBe('password = [masqué]')
    expect(masqueSecrets('mot de passe : Tr0ub4dor')).toBe('mot de passe : [masqué]')
    expect(masqueSecrets('mdp=azerty')).toBe('mdp=[masqué]')
    expect(masqueSecrets('GITHUB_TOKEN=abc123')).toBe('GITHUB_TOKEN=[masqué]')
    expect(masqueSecrets('secret: "a b c"')).toBe('secret: [masqué]')
    expect(masqueSecrets('api_key: xyz789\nsuite')).toBe('api_key: [masqué]\nsuite')
    expect(masqueSecrets('Token = x1\r\n')).toBe('Token = [masqué]\r\n')
  })
  test('URL avec identifiants user:pass@', () => {
    expect(masqueSecrets('https://bob:s3cret@exemple.fr/x')).toBe('https://[masqué]@exemple.fr/x')
  })
  test('URL postgres:// entière', () => {
    expect(masqueSecrets('base postgresql://postgres.ref:pw@pooler.exemple.com:5432/postgres ici')).toBe('base [masqué] ici')
  })
  test('adresse e-mail', () => {
    expect(masqueSecrets('écris à prenom.nom+tag@exemple.fr demain')).toBe('écris à [masqué] demain')
  })
})

describe('masqueSecrets : pas de faux positif sur du texte courant', () => {
  test('les mots seuls, une phrase avec deux-points, des comptes', () => {
    const textes = [
      'Le token : il expire vite.',
      'Le mot de passe doit être long.',
      'Budget de tokens: 1500',
      'tokens: 1500',
      'Secret partagé avec l’équipe',
      'une phrase normale : rien ici',
      'token === undefined',
      'les préfixes sk-ant- et sb_secret_ sont masqués',
      'eyJ est le début d’un JWT, AKIA celui d’une clé AWS',
      'vue@3.4.0 et @types/node',
      'Voir https://exemple.fr/page?x=1',
      'Chemin hooks/coffre-note.ts, fonction masqueSecrets',
    ]
    for (const t of textes) expect(masqueSecrets(t)).toBe(t)
  })
})

describe('masqueSecrets : robustesse', () => {
  test('idempotent, un non-texte devient un texte, chaque motif est nommé', () => {
    const t = 'password = hunter2 et prenom@exemple.fr'
    expect(masqueSecrets(masqueSecrets(t))).toBe(masqueSecrets(t))
    expect(masqueSecrets(undefined as unknown as string)).toBe('')
    expect(masqueSecrets(42 as unknown as string)).toBe('42')
    expect(MOTIFS_SECRETS.every(m => m.nom !== '' && m.re.global)).toBe(true)
  })
})
