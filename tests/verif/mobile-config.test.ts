// La commande de lancement de la preuve mobile (v3.15) : configurations de .vscode/launch.json (JSONC), flavors Gradle (.kts et groovy)
// avec env/<flavor>.json, arguments par plateforme (--flavor retiré sur iOS sans schéma), choix gardé, commande du doctor, lancement
// précoce, échec rapide lu dans la sortie. Écrits d'après le contrat, pas d'après le code.
import { describe, expect, test } from 'claude-code/testing'

import {
  argsPour,
  choixAGarder,
  commandeRetenue,
  configsDeLaunch,
  envDepuis,
  etiquetteChoix,
  flavorsGradle,
  lancementPrecoce,
  lancementsDe,
  lireJsonc,
  parlePreuveMobile,
  retrouveChoix,
  schemasDe,
} from '../../hooks/verif/mobile-config'
import { appFailedFromOutput, runCommand } from '../../hooks/verif/mobile'
import type { Appareil, MobileApp } from '../../types/verif'

const FLUTTER: MobileApp = { framework: 'flutter', plateformes: ['android', 'ios'], origine: 'pubspec.yaml (flutter)' }
const A51: Appareil = { id: '192.168.1.13:40481', nom: 'SM A515F', plateforme: 'android', type: 'physique', etat: 'connecte', capture: true }
const IPHONE: Appareil = { id: '00008140-00007969262B001C', nom: 'iPhone de Lilian', plateforme: 'ios', type: 'physique', etat: 'connecte', capture: false }

/** Le launch.json de router_app, en JSONC : commentaires, virgules finales, web et release mêlés. */
const LAUNCH = `{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "dev → Android",
      "request": "launch",
      "type": "dart",
      "program": "lib/main.dart",
      "args": ["--flavor", "dev", "--dart-define-from-file=env/dev.json"],
    },
    /* staging : la bêta */
    {
      "name": "staging → Android",
      "request": "launch",
      "type": "dart",
      "args": ["--flavor", "staging", "--dart-define-from-file=env/staging.json"]
    },
    {
      "name": "prod → Android",
      "type": "dart",
      "args": ["--flavor", "prod", "--dart-define-from-file=env/prod.json"]
    },
    {
      // iPhone physique : iOS n'a pas de flavors (un seul scheme Runner) → pas de --flavor. Une URL : http://192.168.1.20
      "name": "dev → iPhone (physique)",
      "type": "dart",
      "deviceId": "00008140-00007969262B001C",
      "args": ["--dart-define-from-file=env/dev.json"]
    },
    { "name": "dev → Edge (chrome)", "type": "dart", "deviceId": "chrome", "args": ["--dart-define-from-file=env/dev.json"] },
    { "name": "prod → Android (release)", "type": "dart", "flutterMode": "release", "args": ["--flavor", "prod", "--dart-define-from-file=env/prod.json"] },
    { "name": "Attacher", "type": "dart", "request": "attach" },
    { "name": "Node", "type": "node", "program": "x.js" },
  ],
}`

const KTS = `plugins { id("com.android.application") }
android {
    namespace = "app.router"
    flavorDimensions += "environment"
    // productFlavors { create("commente") {} }
    productFlavors {
        create("dev") {
            dimension = "environment"
            applicationIdSuffix = ".dev"
            resValue("string", "app_name", "RouteR Dev")
        }
        create("staging") { dimension = "environment" }
        create("prod") {
            dimension = "environment"
        }
    }
    signingConfigs {
        if (keystorePropertiesFile.exists()) {
            create("release") { keyAlias = "x" }
        }
    }
}`

const GROOVY = `android {
    flavorDimensions 'env'
    productFlavors {
        dev {
            dimension 'env'
            applicationIdSuffix '.dev'
        }
        staging {
            dimension 'env'
        }
        all { flavor -> flavor.resValue 'string', 'x', 'y' }
    }
    buildTypes { release { minifyEnabled false } }
}`

describe('détection des configurations de lancement', () => {
  test('lireJsonc : commentaires // et /* */, virgules finales ; « // » dans une chaîne gardé ; illisible → undefined', () => {
    expect(lireJsonc('{ // a\n "u": "http://x/y", /* b */ "l": [1, 2,], }')).toEqual({ u: 'http://x/y', l: [1, 2] })
    expect(lireJsonc('{ pas du json')).toBeUndefined()
  })

  test('launch.json (JSONC) : dev, staging, prod dans l’ordre ; web, attach et non-dart écartés ; dev a ses arguments Android et iOS ; le release ne remplace pas prod', () => {
    const configs = configsDeLaunch(LAUNCH)
    expect(configs.map(c => c.nom)).toEqual(['dev', 'staging', 'prod'])
    expect(configs.every(c => c.origine === 'launch.json')).toBe(true)
    expect(configs[0]!.args).toEqual({ android: ['--flavor', 'dev', '--dart-define-from-file=env/dev.json'], ios: ['--dart-define-from-file=env/dev.json'] })
    expect(configs[2]!.args.android).toEqual(['--flavor', 'prod', '--dart-define-from-file=env/prod.json'])
    expect(configsDeLaunch(undefined)).toEqual([])
    expect(configsDeLaunch('{ "configurations": 3 }')).toEqual([])
  })

  test('launch.json : nom court d’après --flavor=x, sinon env/<nom>.json, sinon le nom ; mode release et point d’entrée gardés', () => {
    const c = configsDeLaunch(
      JSON.stringify({
        configurations: [
          { name: 'A', type: 'dart', args: ['--flavor=qa'] },
          { name: 'B', type: 'dart', args: ['--dart-define-from-file=config/recette.json'], flutterMode: 'profile', program: 'lib/main_recette.dart' },
          { name: 'Simple', type: 'dart' },
        ],
      }),
    )
    expect(c.map(x => x.nom)).toEqual(['qa', 'recette', 'Simple'])
    expect(c[1]!.args.toutes).toEqual(['--dart-define-from-file=config/recette.json', '--profile', '-t', 'lib/main_recette.dart'])
    expect(c[2]!.args.toutes).toEqual([])
  })

  test('flavors Gradle : Kotlin (create("…") dans productFlavors seulement, commentaires ignorés) et Groovy (blocs nommés, all écarté)', () => {
    expect(flavorsGradle(KTS)).toEqual(['dev', 'staging', 'prod'])
    expect(flavorsGradle(GROOVY)).toEqual(['dev', 'staging'])
    expect(flavorsGradle('android { defaultConfig { minSdk 23 } }')).toEqual([])
    expect(flavorsGradle(undefined)).toEqual([])
  })

  test('lancementsDe : launch.json d’abord ; sinon les flavors Gradle, --dart-define-from-file seulement si env/<flavor>.json existe ; sinon rien', () => {
    expect(lancementsDe({ read: { '.vscode/launch.json': LAUNCH, 'android/app/build.gradle.kts': KTS } }).map(c => c.origine)).toEqual(['launch.json', 'launch.json', 'launch.json'])
    const gradle = lancementsDe({ read: { 'android/app/build.gradle.kts': KTS }, envs: ['dev', 'staging'] })
    expect(gradle.map(c => [c.nom, c.origine, c.args.toutes])).toEqual([
      ['dev', 'gradle', ['--flavor', 'dev', '--dart-define-from-file=env/dev.json']],
      ['staging', 'gradle', ['--flavor', 'staging', '--dart-define-from-file=env/staging.json']],
      ['prod', 'gradle', ['--flavor', 'prod']],
    ])
    expect(lancementsDe({ read: { 'android/app/build.gradle': GROOVY } }).map(c => c.nom)).toEqual(['dev', 'staging'])
    expect(lancementsDe({ read: {} })).toEqual([])
    expect(schemasDe(['Runner.xcscheme', 'dev.xcscheme', 'notes.txt'])).toEqual(['Runner', 'dev'])
  })
})

describe('arguments par plateforme', () => {
  const [dev, staging] = configsDeLaunch(LAUNCH)
  const gradleDev = lancementsDe({ read: { 'android/app/build.gradle.kts': KTS }, envs: ['dev'] })[0]

  test('Android : les arguments de la configuration après -d ; sans configuration, flutter run nu', () => {
    expect(runCommand(FLUTTER, A51, argsPour(staging, 'android', []))).toEqual(['flutter', 'run', '-d', A51.id, '--flavor', 'staging', '--dart-define-from-file=env/staging.json'])
    expect(runCommand(FLUTTER, A51, argsPour(undefined, 'android', []))).toEqual(['flutter', 'run', '-d', A51.id])
  })

  test('iOS sans schéma du même nom : --flavor retiré, --dart-define-from-file gardé ; avec le schéma : gardé', () => {
    expect(argsPour(dev, 'ios', ['Runner'])).toEqual(['--dart-define-from-file=env/dev.json'])
    expect(argsPour(staging, 'ios', ['Runner'])).toEqual(['--dart-define-from-file=env/staging.json'])
    expect(argsPour(gradleDev, 'ios', [])).toEqual(['--dart-define-from-file=env/dev.json'])
    expect(argsPour(gradleDev, 'ios', ['Runner', 'dev'])).toEqual(['--flavor', 'dev', '--dart-define-from-file=env/dev.json'])
    expect(argsPour({ nom: 'qa', args: { toutes: ['--flavor=qa'] }, origine: 'launch.json' }, 'ios', [])).toEqual([])
    expect(runCommand(FLUTTER, IPHONE, argsPour(staging, 'ios', ['Runner']))).toEqual(['flutter', 'run', '-d', IPHONE.id, '--dart-define-from-file=env/staging.json'])
  })

  test('lancé depuis un worktree voisin : le fichier env relatif est pris dans la racine ; absolu ou même dossier, inchangé', () => {
    const args = ['--flavor', 'dev', '--dart-define-from-file=env/dev.json']
    expect(envDepuis(args, '/Users/x/router_app', '/Users/x/router_app-1021')).toEqual(['--flavor', 'dev', '--dart-define-from-file=/Users/x/router_app/env/dev.json'])
    expect(envDepuis(args, '/Users/x/router_app', '/Users/x/router_app')).toBe(args)
    expect(envDepuis(['--dart-define-from-file=C:\\env\\dev.json'], 'C:/a', 'C:/b')).toEqual(['--dart-define-from-file=C:\\env\\dev.json'])
  })
})

describe('choix gardé', () => {
  const configs = configsDeLaunch(LAUNCH)
  const EMU: Appareil = { id: 'emulator-5554', nom: 'sdk gphone64 arm64', plateforme: 'android', type: 'emulateur', etat: 'connecte', capture: true }

  test('retrouvé s’il vaut encore : appareil parmi les candidats, configuration parmi celles du projet ; sinon undefined', () => {
    const garde = { config: 'staging', appareil: A51.id, nom: A51.nom, plateforme: 'android' as const, le: '2026-12-05T09:00:00.000Z' }
    expect(retrouveChoix(garde, [EMU, A51], configs)).toEqual({ appareil: A51, config: configs[1] })
    expect(retrouveChoix(garde, [EMU], configs)).toBeUndefined()
    expect(retrouveChoix({ ...garde, config: 'recette' }, [A51], configs)).toBeUndefined()
    expect(retrouveChoix({ ...garde, config: undefined }, [A51], configs)).toBeUndefined()
    expect(retrouveChoix({ ...garde, config: undefined }, [A51], [])).toEqual({ appareil: A51, config: undefined })
    expect(retrouveChoix(undefined, [A51], configs)).toBeUndefined()
  })

  test('gardé sous forme courte, et dit « staging sur SM A515F »', () => {
    expect(choixAGarder({ appareil: A51, config: configs[1] }, '2026-12-05T09:00:00.000Z')).toEqual({ config: 'staging', appareil: A51.id, nom: 'SM A515F', plateforme: 'android', le: '2026-12-05T09:00:00.000Z' })
    expect(choixAGarder({ appareil: A51 }, 'x')).toEqual({ appareil: A51.id, nom: 'SM A515F', plateforme: 'android', le: 'x' })
    expect(etiquetteChoix({ appareil: A51, config: configs[1] })).toBe('staging sur SM A515F')
    expect(etiquetteChoix({ appareil: A51 })).toBe('SM A515F')
  })

  test('commande du doctor : le choix gardé, sinon la première configuration, sinon flutter run nu', () => {
    const l = { configs, schemas: ['Runner'] }
    expect(commandeRetenue(FLUTTER, l, { config: 'staging', appareil: A51.id, nom: A51.nom, plateforme: 'android', le: '2026-12-05T09:00:00.000Z' })).toBe(
      `flutter run -d ${A51.id} --flavor staging --dart-define-from-file=env/staging.json (choix gardé : staging sur SM A515F, le 2026-12-05)`,
    )
    expect(commandeRetenue(FLUTTER, l, { config: 'dev', appareil: IPHONE.id, nom: IPHONE.nom, plateforme: 'ios', le: '2026-12-05T09:00:00.000Z' })).toContain(
      `flutter run -d ${IPHONE.id} --dart-define-from-file=env/dev.json (choix gardé`,
    )
    expect(commandeRetenue(FLUTTER, l, undefined)).toBe('flutter run -d <appareil> --flavor dev --dart-define-from-file=env/dev.json (première configuration détectée : dev, launch.json)')
    expect(commandeRetenue(FLUTTER, { configs: [], schemas: [] }, undefined)).toBe('flutter run -d <appareil> (aucune configuration de lancement : flutter run nu)')
  })
})

describe('lancement précoce', () => {
  const agent = (subagentType: string, status: 'waiting' | 'running' | 'done' | 'failed' | 'blocked', titres: string[] = ['Coder']) => ({
    subagentType,
    status,
    tasks: titres.map(title => ({ title, kind: 'codage' as const, status: 'completed' as const })),
  })
  const VERIF = 'revo-flow:verifier'

  test('un critère ou une tâche du vérificateur parle de preuve mobile, les autres agents ont fini, le vérificateur attend : oui', () => {
    expect(lancementPrecoce([agent('general-purpose', 'done'), agent(VERIF, 'waiting', ['Juger'])], ['Preuve mobile : l’écran affiche le créneau'])).toBe(true)
    expect(lancementPrecoce([agent('general-purpose', 'failed'), agent(VERIF, 'waiting', ['Voir l’écran sur l’émulateur'])], ['Le bouton reste actif'])).toBe(true)
  })

  test('sinon non : rien de mobile, un agent au travail, ou le vérificateur déjà lancé', () => {
    expect(lancementPrecoce([agent('general-purpose', 'done'), agent(VERIF, 'waiting', ['Juger les critères'])], ['L’écran Réservation affiche le créneau choisi'])).toBe(false)
    expect(lancementPrecoce([agent('general-purpose', 'running'), agent(VERIF, 'waiting')], ['Preuve mobile du créneau'])).toBe(false)
    expect(lancementPrecoce([agent('general-purpose', 'done'), agent(VERIF, 'running')], ['Preuve mobile du créneau'])).toBe(false)
    expect(lancementPrecoce([agent('general-purpose', 'done')], ['Preuve mobile du créneau'])).toBe(false)
    expect(parlePreuveMobile(['vu sur l’A51', 'rien'])).toBe(true)
    expect(parlePreuveMobile(['Le panier affiche le total'])).toBe(false)
  })
})

describe('échec rapide', () => {
  test('appFailedFromOutput : .apk introuvable, flavor, schéma Xcode, Could not find, fichier env illisible ; une sortie saine ne dit rien', () => {
    expect(appFailedFromOutput("Running Gradle task 'assembleDebug'...\nGradle build failed to produce an .apk file. It's likely that this file was generated under /x/build, but the tool couldn't find it.\n")).toBe(
      "Gradle build failed to produce an .apk file. It's likely that this file was generated under /x/build, but the tool couldn't find it.",
    )
    expect(appFailedFromOutput('Error: no .apk found\n')).toBe('Error: no .apk found')
    expect(appFailedFromOutput('The Xcode project does not define custom schemes. You cannot use the --flavor option.\n')).toContain('--flavor option')
    expect(appFailedFromOutput('Could not find an option named "flavour".\n')).toBe('Could not find an option named "flavour".')
    expect(appFailedFromOutput('Did not find the file passed to "--dart-define-from-file". Path: env/qa.json\n')).toBe('Did not find the file passed to "--dart-define-from-file". Path: env/qa.json')
    expect(appFailedFromOutput('Unable to read file env/qa.json: not found\n')).toBe('Unable to read file env/qa.json: not found')
    expect(appFailedFromOutput("Launching lib/main.dart on SM A515F in debug mode...\nRunning Gradle task 'assembleDevDebug'...\n✓ Built build/app/outputs/flutter-apk/app-dev-debug.apk\n")).toBeUndefined()
  })
})
