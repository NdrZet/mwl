package com.mwl.music.ui.screens

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.ArrowCircleDown
import androidx.compose.material.icons.rounded.BarChart
import androidx.compose.material.icons.rounded.BrightnessAuto
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.LightMode
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.PersonOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.data.AppLanguage
import com.mwl.music.data.AppThemeMode
import com.mwl.music.data.AudioFormatters
import com.mwl.music.data.MwlApiClient
import com.mwl.music.data.SessionDto
import com.mwl.music.ui.components.BadgeChip
import com.mwl.music.ui.components.ConfirmDialog
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.MwlThemeTokens
import com.mwl.music.ui.theme.TabularTextStyle
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel
import java.util.Locale
import kotlin.math.roundToLong

private const val MIN_SLIDER_MB = 250f
private const val MAX_SLIDER_MB = 10_240f // 10 GB

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = MwlThemeTokens.extendedColors
    val layoutDirection = LocalLayoutDirection.current

    val session by viewModel.session.collectAsStateWithLifecycle()
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val uiState by viewModel.settingsUiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.refreshSettingsData()
    }

    var accountExpanded by rememberSaveable { mutableStateOf(false) }
    var appearanceExpanded by rememberSaveable { mutableStateOf(false) }
    var playbackExpanded by rememberSaveable { mutableStateOf(false) }
    var storageExpanded by rememberSaveable { mutableStateOf(false) }

    var showClearCacheDialog by remember { mutableStateOf(false) }
    var showClearPinnedDialog by remember { mutableStateOf(false) }
    var showSignOutDialog by remember { mutableStateOf(false) }
    var sessionPendingRevoke by remember { mutableStateOf<SessionDto?>(null) }

    val persistedMb = remember(settings.autoCacheMaxBytes) {
        (settings.autoCacheMaxBytes / (1024L * 1024L)).toFloat().coerceIn(MIN_SLIDER_MB, MAX_SLIDER_MB)
    }
    var sliderMb by remember(persistedMb) { mutableFloatStateOf(persistedMb) }

    val username = uiState.user?.username ?: session?.username.orEmpty()
    val roleText = uiState.user?.role ?: session?.role.orEmpty()
    val serverUrl = session?.serverUrl.orEmpty()
    val isCleartext = serverUrl.isNotBlank() && MwlApiClient.isCleartextServer(serverUrl)
    val dynamicColorSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

    val themeSummary = when (settings.themeMode) {
        AppThemeMode.SYSTEM -> strings.themeSystem
        AppThemeMode.DARK -> strings.themeDark
        AppThemeMode.LIGHT -> strings.themeLight
    }
    val langSummary = when (settings.language) {
        AppLanguage.AUTO -> strings.languageAuto
        AppLanguage.EN -> strings.languageEnglish
        AppLanguage.RU -> strings.languageRussian
    }

    val listPadding = PaddingValues(
        start = contentPadding.calculateStartPadding(layoutDirection),
        end = contentPadding.calculateEndPadding(layoutDirection),
        top = 8.dp,
        bottom = contentPadding.calculateBottomPadding() + 24.dp
    )

    Column(modifier = Modifier.fillMaxSize()) {
        CenterAlignedTopAppBar(
            title = {
                Text(
                    text = strings.navSettings,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            },
            navigationIcon = {
                IconButton(onClick = { viewModel.popBackStack() }) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = strings.back
                    )
                }
            },
            windowInsets = WindowInsets(0, 0, 0, 0),
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                containerColor = colorScheme.background,
                titleContentColor = colorScheme.onBackground
            ),
            modifier = Modifier.padding(top = contentPadding.calculateTopPadding())
        )

        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentPadding = listPadding
        ) {
            // Top 2 Quick-Toggle Metric Tiles
            item(key = "settings_quick_tiles") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Max)
                        .padding(horizontal = 16.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    val themeIcon = when (settings.themeMode) {
                        AppThemeMode.SYSTEM -> Icons.Rounded.BrightnessAuto
                        AppThemeMode.DARK -> Icons.Rounded.DarkMode
                        AppThemeMode.LIGHT -> Icons.Rounded.LightMode
                    }
                    QuickToggleTile(
                        icon = themeIcon,
                        title = strings.themeLabel,
                        value = themeSummary,
                        isActive = settings.themeMode != AppThemeMode.SYSTEM,
                        onClick = {
                            val next = when (settings.themeMode) {
                                AppThemeMode.SYSTEM -> AppThemeMode.DARK
                                AppThemeMode.DARK -> AppThemeMode.LIGHT
                                AppThemeMode.LIGHT -> AppThemeMode.SYSTEM
                            }
                            viewModel.setThemeMode(next)
                        },
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                    )

                    QuickToggleTile(
                        icon = Icons.Rounded.HighQuality,
                        title = strings.flacOnlyLabel,
                        value = if (settings.flacOnlySearch) strings.toggleOn else strings.toggleOff,
                        isActive = settings.flacOnlySearch,
                        onClick = { viewModel.setFlacOnlySearch(!settings.flacOnlySearch) },
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                    )
                }
            }

            // Account & Sync Highlight Row
            item(key = "settings_sync_banner") {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    shape = RoundedCornerShape(16.dp),
                    color = colorScheme.surfaceContainer
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = username,
                                    style = MaterialTheme.typography.titleMedium.copy(
                                        fontWeight = FontWeight.Bold
                                    ),
                                    color = colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                val subtitleParts = buildList {
                                    if (roleText.isNotBlank()) add(roleText.uppercase(Locale.US))
                                    if (serverUrl.isNotBlank()) {
                                        add(
                                            serverUrl
                                                .removePrefix("https://")
                                                .removePrefix("http://")
                                                .trimEnd('/')
                                        )
                                    }
                                }
                                if (subtitleParts.isNotEmpty()) {
                                    Text(
                                        text = subtitleParts.joinToString(" · "),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }
                            Button(
                                onClick = { viewModel.syncLibrary() },
                                enabled = !uiState.isSyncing,
                                shape = RoundedCornerShape(50),
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                                modifier = Modifier.heightIn(min = 44.dp)
                            ) {
                                if (uiState.isSyncing) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(16.dp),
                                        strokeWidth = 2.dp,
                                        color = colorScheme.onPrimary
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                } else {
                                    Icon(
                                        imageVector = Icons.Rounded.Sync,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp)
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                }
                                Text(text = strings.syncShort, maxLines = 1)
                            }
                        }

                        if (isCleartext) {
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = extendedColors.warningBg,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.WarningAmber,
                                        contentDescription = null,
                                        tint = extendedColors.warningContent,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Text(
                                        text = strings.cleartextHttpWarning,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = extendedColors.warningContent
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 1. Account & Sessions
            item(key = "cat_account") {
                ExpandableSettingsCategory(
                    icon = Icons.Rounded.PersonOutline,
                    title = strings.settingsCategoryAccount,
                    summary = "$username · ${strings.sessionsCount(uiState.sessions.size)}",
                    expanded = accountExpanded,
                    onToggle = { accountExpanded = !accountExpanded }
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = serverUrl,
                            style = MaterialTheme.typography.bodySmall,
                            color = colorScheme.onSurfaceVariant
                        )
                        StorageRow(
                            label = strings.lastSynced,
                            value = uiState.lastSyncAt?.take(19)?.replace('T', ' ') ?: strings.neverSynced
                        )
                        HorizontalDivider(color = colorScheme.outlineVariant)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = strings.sectionSessions,
                                style = MaterialTheme.typography.labelLarge,
                                color = colorScheme.onSurface
                            )
                            IconButton(
                                onClick = { viewModel.refreshSettingsData() },
                                enabled = !uiState.isLoadingSessions
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Refresh,
                                    contentDescription = strings.refresh,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }

                        when {
                            uiState.isLoadingSessions && uiState.sessions.isEmpty() -> {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(24.dp),
                                    strokeWidth = 2.dp
                                )
                            }
                            uiState.sessions.isEmpty() -> {
                                Text(
                                    text = uiState.sessionsError ?: strings.networkError,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colorScheme.onSurfaceVariant
                                )
                            }
                            else -> {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    uiState.sessions.forEachIndexed { index, device ->
                                        if (index > 0) {
                                            HorizontalDivider(color = colorScheme.outlineVariant)
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Icon(
                                                imageVector = Icons.Rounded.Devices,
                                                contentDescription = null,
                                                tint = if (device.isCurrent) colorScheme.primary else colorScheme.onSurfaceVariant,
                                                modifier = Modifier.size(20.dp)
                                            )
                                            Spacer(modifier = Modifier.width(10.dp))
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = device.deviceName.ifBlank { device.platform },
                                                    style = MaterialTheme.typography.bodyMedium.copy(
                                                        fontWeight = FontWeight.Medium
                                                    ),
                                                    color = colorScheme.onSurface,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                                ) {
                                                    Text(
                                                        text = device.platform,
                                                        style = MaterialTheme.typography.bodySmall,
                                                        color = colorScheme.onSurfaceVariant
                                                    )
                                                    if (device.isCurrent) {
                                                        BadgeChip(
                                                            text = strings.currentDevice,
                                                            backgroundColor = extendedColors.offlineBadgeBg,
                                                            contentColor = extendedColors.offlineBadgeContent
                                                        )
                                                    }
                                                }
                                            }
                                            if (!device.isCurrent) {
                                                TextButton(
                                                    onClick = { sessionPendingRevoke = device },
                                                    modifier = Modifier.heightIn(min = 48.dp)
                                                ) {
                                                    Text(text = strings.revoke, color = colorScheme.error)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 2. Appearance & Language
            item(key = "cat_appearance") {
                ExpandableSettingsCategory(
                    icon = Icons.Rounded.Palette,
                    title = strings.settingsCategoryAppearance,
                    summary = "$themeSummary · $langSummary",
                    expanded = appearanceExpanded,
                    onToggle = { appearanceExpanded = !appearanceExpanded }
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = strings.themeLabel,
                                style = MaterialTheme.typography.labelLarge,
                                color = colorScheme.onSurface
                            )
                            val themes = listOf(
                                AppThemeMode.SYSTEM to strings.themeSystem,
                                AppThemeMode.DARK to strings.themeDark,
                                AppThemeMode.LIGHT to strings.themeLight
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                themes.forEach { (mode, label) ->
                                    FilterChip(
                                        selected = settings.themeMode == mode,
                                        onClick = { viewModel.setThemeMode(mode) },
                                        label = { Text(text = label) }
                                    )
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = strings.dynamicColor,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = if (dynamicColorSupported) {
                                        colorScheme.onSurface
                                    } else {
                                        colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
                                    }
                                )
                                Text(
                                    text = strings.dynamicColorSubtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colorScheme.onSurfaceVariant
                                )
                            }
                            Spacer(modifier = Modifier.width(12.dp))
                            Switch(
                                checked = settings.dynamicColor && dynamicColorSupported,
                                onCheckedChange = { viewModel.setDynamicColor(it) },
                                enabled = dynamicColorSupported
                            )
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = strings.languageLabel,
                                style = MaterialTheme.typography.labelLarge,
                                color = colorScheme.onSurface
                            )
                            val languages = listOf(
                                AppLanguage.AUTO to strings.languageAuto,
                                AppLanguage.EN to strings.languageEnglish,
                                AppLanguage.RU to strings.languageRussian
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                languages.forEach { (lang, label) ->
                                    FilterChip(
                                        selected = settings.language == lang,
                                        onClick = { viewModel.setLanguage(lang) },
                                        label = { Text(text = label) }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 3. Playback & Lyrics
            item(key = "cat_playback") {
                val qualitySummary = if (settings.flacOnlySearch) strings.flacOnlyBadge else strings.allFormatsShort
                ExpandableSettingsCategory(
                    icon = Icons.Rounded.GraphicEq,
                    title = strings.settingsCategoryPlayback,
                    summary = "${strings.translationLanguage}: ${settings.translateTargetLang.uppercase(Locale.US)} · $qualitySummary",
                    expanded = playbackExpanded,
                    onToggle = { playbackExpanded = !playbackExpanded }
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = strings.flacOnlyLabel,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = colorScheme.onSurface
                                )
                                Text(
                                    text = strings.flacOnlySubtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colorScheme.onSurfaceVariant
                                )
                            }
                            Spacer(modifier = Modifier.width(12.dp))
                            Switch(
                                checked = settings.flacOnlySearch,
                                onCheckedChange = { viewModel.setFlacOnlySearch(it) }
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = strings.extendedCatalogLabel,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = colorScheme.onSurface
                                )
                                Text(
                                    text = strings.extendedCatalogSubtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colorScheme.onSurfaceVariant
                                )
                            }
                            Spacer(modifier = Modifier.width(12.dp))
                            Switch(
                                checked = settings.includeExternalRecs,
                                onCheckedChange = { viewModel.setIncludeExternalRecs(it) }
                            )
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = strings.translationLanguage,
                                style = MaterialTheme.typography.labelLarge,
                                color = colorScheme.onSurface
                            )
                            val targetLangs = listOf(
                                "ru" to strings.langRussian,
                                "en" to strings.langEnglish,
                                "es" to strings.langSpanish,
                                "de" to strings.langGerman,
                                "fr" to strings.langFrench,
                                "ja" to strings.langJapanese
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                targetLangs.forEach { (code, label) ->
                                    FilterChip(
                                        selected = settings.translateTargetLang.equals(code, ignoreCase = true),
                                        onClick = { viewModel.setTranslateTargetLang(code) },
                                        label = { Text(text = label) }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 4. Storage & Offline
            item(key = "cat_storage") {
                ExpandableSettingsCategory(
                    icon = Icons.Rounded.ArrowCircleDown,
                    title = strings.settingsCategoryStorage,
                    summary = "${AudioFormatters.formatBytes(uiState.audioCacheBytes)} · ${AudioFormatters.formatBytes(uiState.pinnedBytes)}",
                    expanded = storageExpanded,
                    onToggle = { storageExpanded = !storageExpanded }
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        StorageRow(
                            label = strings.audioCacheUsed,
                            value = AudioFormatters.formatBytes(uiState.audioCacheBytes)
                        )
                        StorageRow(
                            label = strings.pinnedDownloadsUsed,
                            value = AudioFormatters.formatBytes(uiState.pinnedBytes)
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        StorageRow(
                            label = strings.cacheLimit,
                            value = strings.cacheLimitLabel((sliderMb.roundToLong()) * 1024L * 1024L)
                        )
                        Slider(
                            value = sliderMb,
                            onValueChange = { sliderMb = it },
                            valueRange = MIN_SLIDER_MB..MAX_SLIDER_MB,
                            onValueChangeFinished = {
                                viewModel.updateCacheLimitBytes(sliderMb.roundToLong() * 1024L * 1024L)
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedButton(
                            onClick = { showClearCacheDialog = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                        ) {
                            Icon(Icons.Rounded.DeleteOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(text = strings.clearAudioCache, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = { showClearPinnedDialog = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                        ) {
                            Icon(Icons.Rounded.DownloadDone, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(text = strings.clearPinnedDownloads, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }

            // 5. Listening Stats (direct navigation)
            item(key = "cat_stats") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 64.dp)
                        .clickable { viewModel.openRoute(DetailRoute.Stats) }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.BarChart,
                        contentDescription = null,
                        tint = colorScheme.onSurface,
                        modifier = Modifier.size(24.dp)
                    )
                    Spacer(modifier = Modifier.width(16.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.sectionStats,
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = strings.viewStats,
                            style = MaterialTheme.typography.bodySmall,
                            color = colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colorScheme.onSurfaceVariant
                    )
                }
            }

            // 6. About
            item(key = "cat_about") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 64.dp)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Info,
                        contentDescription = null,
                        tint = colorScheme.onSurface,
                        modifier = Modifier.size(24.dp)
                    )
                    Spacer(modifier = Modifier.width(16.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.settingsCategoryAbout,
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colorScheme.onSurface
                        )
                        Text(
                            text = "${strings.appName} v${uiState.appVersion}",
                            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                            color = colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            // Centered Pill Sign Out Button
            item(key = "settings_sign_out") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Button(
                        onClick = { showSignOutDialog = true },
                        shape = RoundedCornerShape(50),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colorScheme.errorContainer,
                            contentColor = colorScheme.onErrorContainer
                        ),
                        contentPadding = PaddingValues(horizontal = 28.dp, vertical = 12.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.Logout,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(text = strings.signOut, maxLines = 1)
                    }
                }
            }
        }
    }

    if (showClearCacheDialog) {
        ConfirmDialog(
            title = strings.clearAudioCacheConfirmTitle,
            message = strings.clearAudioCacheConfirmMessage,
            confirmLabel = strings.clear,
            isDestructive = true,
            onDismiss = { showClearCacheDialog = false },
            onConfirm = {
                showClearCacheDialog = false
                viewModel.clearAudioCache()
            }
        )
    }

    if (showClearPinnedDialog) {
        ConfirmDialog(
            title = strings.clearPinnedConfirmTitle,
            message = strings.clearPinnedConfirmMessage,
            confirmLabel = strings.delete,
            isDestructive = true,
            onDismiss = { showClearPinnedDialog = false },
            onConfirm = {
                showClearPinnedDialog = false
                viewModel.clearPinnedDownloads()
            }
        )
    }

    val pendingRevoke = sessionPendingRevoke
    if (pendingRevoke != null) {
        ConfirmDialog(
            title = strings.revokeSessionTitle,
            message = strings.revokeSessionMessage,
            confirmLabel = strings.revoke,
            isDestructive = true,
            onDismiss = { sessionPendingRevoke = null },
            onConfirm = {
                sessionPendingRevoke = null
                viewModel.revokeSession(pendingRevoke.id)
            }
        )
    }

    if (showSignOutDialog) {
        ConfirmDialog(
            title = strings.signOutConfirmTitle,
            message = strings.signOutConfirmMessage,
            confirmLabel = strings.signOut,
            isDestructive = true,
            onDismiss = { showSignOutDialog = false },
            onConfirm = {
                showSignOutDialog = false
                viewModel.signOut()
            }
        )
    }
}

@Composable
private fun QuickToggleTile(
    icon: ImageVector,
    title: String,
    value: String,
    isActive: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = modifier
            .heightIn(min = 84.dp)
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = if (isActive) colorScheme.primaryContainer.copy(alpha = 0.55f) else colorScheme.surfaceContainerHigh
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (isActive) colorScheme.primary else colorScheme.onSurfaceVariant,
                modifier = Modifier.size(22.dp)
            )
            Spacer(modifier = Modifier.height(10.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = value,
                style = MaterialTheme.typography.bodySmall,
                color = if (isActive) colorScheme.primary else colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun ExpandableSettingsCategory(
    icon: ImageVector,
    title: String,
    summary: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    content: @Composable () -> Unit
) {
    val colorScheme = MaterialTheme.colorScheme
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 64.dp)
                .clickable(onClick = onToggle)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (expanded) colorScheme.primary else colorScheme.onSurface,
                modifier = Modifier.size(24.dp)
            )
            Spacer(modifier = Modifier.width(16.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = summary,
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            Icon(
                imageVector = if (expanded) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown,
                contentDescription = null,
                tint = colorScheme.onSurfaceVariant
            )
        }

        AnimatedVisibility(visible = expanded) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
                shape = RoundedCornerShape(14.dp),
                color = colorScheme.surfaceContainerLow
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp)
                ) {
                    content()
                }
            }
        }
    }
}

@Composable
private fun StorageRow(
    label: String,
    value: String
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f)
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium.merge(TabularTextStyle).copy(
                fontWeight = FontWeight.Medium
            ),
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
