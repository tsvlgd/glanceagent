// What is in the settings window, in order. Pure: only names of settings. Their
// words, limits and choices come from the schema, which `glanceagent config` reads
// too, so both say the same. tests/integration/settings.test.js compares them.

export const PAGES = [
    {title: 'Icons', icon: 'preferences-desktop-display-symbolic', groups: [
        {title: 'Look', keys: ['logo-size', 'animate-working', 'hide-idle']},
        {title: 'Place', keys: ['panel-indicators', 'desktop-tiles', 'show-on', 'desktop-play'], places: true},
        {title: 'When the desktop icons do not float', keys: ['edge', 'offset-x', 'offset-y', 'spacing']},
    ]},
    {title: 'Notifications', icon: 'preferences-system-notifications-symbolic', groups: [
        {title: 'Notifications', keys: ['approvals-get-through', 'notify-approval', 'notify-completed', 'notify-error',
            'notify-terminated', 'min-turn-seconds', 'completed-hold-seconds']},
    ]},
    {title: 'Privacy', icon: 'preferences-system-privacy-symbolic', groups: [
        {title: 'Privacy', keys: ['show-prompt-text']},
        {title: 'Terminal', keys: ['terminal-command']},
    ]},
];

// Not for a person to fill in: saved when an icon is dropped (the window has
// buttons that forget them), what fits the bar, and an earlier name of logo-size.
export const INTERNAL = ['size-limit', 'tile-positions', 'panel-placement', 'icon-size'];
