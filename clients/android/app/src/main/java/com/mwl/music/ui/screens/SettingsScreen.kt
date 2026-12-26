package com.mwl.music.ui.screens

import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.BarChart
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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

    val session by viewModel.session.collectAsStateWithLifecycle()
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val uiState by viewModel.settingsUiState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        viewModel.refreshSettingsData()
    }

    var showClearCacheDialog by remember { mutableStateOf(false) }
    var showClearPinnedDialog by remember { mutableStateOf(false) }
    var showSignOutDialog by remember { mutableStateOf(false) }
    var sessionPendingRevoke by remember { mutableStateOf<SessionDto?>(null) }

    val persistedMb = remember(settings.autoCacheMaxBytes) {
        (settings.autoCacheMaxBytes / (1024L * 1024L)).toFloat().coerceIn(MIN_SLIDER_MB, MAX_SLIDER_MB)
    }
    var sliderMb by remember(persistedMb) { mutableFloatStateOf(persistedMb) }

    val serverUrl = session?.serverUrl.orEmpty()
    val isCleartext = serverUrl.isNotBlank() && MwlApiClient.isCleartextServer(serverUrl)
    val dynamicColorSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item(key = "settings_title") {
            Text(
                text = strings.navSettings,
                style = MaterialTheme.typography.headlineLarge,
                color = colorScheme.onBackground,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp)
            )
        }

        // Account & Server
        item(key = "settings_account") {
            SettingsCard(title = strings.sectionAccount) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Person,
                        contentDescription = null,
                        tint = colorScheme.primary,
                        modifier = Modifier.size(28.dp)
                    )
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = uiState.user?.username ?: session?.username.orEmpty(),
                            style = MaterialTheme.typography.titleMedium,
                            color = colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        val roleText = uiState.user?.role ?: session?.role.orEmpty()
                        if (roleText.isNotBlank()) {
                            Text(
                                text = roleText.uppercase(),
                                style = MaterialTheme.typography.labelSmall,
                                color = colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = serverUrl,
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )

                if (isCleartext) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = extendedColors.warningBg,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = extendedColors.warningContent,
                                modifier = Modifier.size(18.dp)
                            )
                            Text(
                                text = strings.cleartextHttpWarning,
                                style = MaterialTheme.typography.bodySmall,
                                color = extendedColors.warningContent
                            )
                        }
                    }
                }

                HorizontalDivider(
                    modifier = Modifier.padding(vertical = 12.dp),
                    color = colorScheme.outlineVariant
                )

                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = strings.lastSynced,
                        style = MaterialTheme.typography.labelMedium,
                        color = colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = uiState.lastSyncAt?.take(19)?.replace('T', ' ') ?: strings.neverSynced,
                        style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                        color = colorScheme.onSurface
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Button(
                        onClick = { viewModel.syncLibrary() },
                        enabled = !uiState.isSyncing,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                    ) {
                        if (uiState.isSyncing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = colorScheme.onPrimary
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(text = strings.syncing, maxLines = 1)
                        } else {
                            Icon(
                                imageVector = Icons.Rounded.Sync,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(text = strings.syncLibraryNow, maxLines = 1)
                        }
                    }
                }
            }
        }

        // Appearance
        item(key = "settings_appearance") {
            SettingsCard(title = strings.sectionAppearance) {
                Text(
                    text = strings.themeLabel,
                    style = MaterialTheme.typography.labelLarge,
                    color = colorScheme.onSurface
                )
                Spacer(modifier = Modifier.height(8.dp))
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

                Spacer(modifier = Modifier.height(14.dp))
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

                Spacer(modifier = Modifier.height(14.dp))
                Text(
                    text = strings.languageLabel,
                    style = MaterialTheme.typography.labelLarge,
                    color = colorScheme.onSurface
                )
                Spacer(modifier = Modifier.height(8.dp))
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

        // Playback & Recommendations
        item(key = "settings_playback") {
            SettingsCard(title = strings.sectionPlayback) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.includeOnlineRecs,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colorScheme.onSurface
                        )
                        Text(
                            text = strings.includeOnlineRecsSubtitle,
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

                Spacer(modifier = Modifier.height(14.dp))
                Text(
                    text = strings.translationLanguage,
                    style = MaterialTheme.typography.labelLarge,
                    color = colorScheme.onSurface
                )
                Spacer(modifier = Modifier.height(8.dp))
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

        // Offline Storage
        item(key = "settings_storage") {
            SettingsCard(title = strings.sectionOfflineStorage) {
                StorageRow(
                    label = strings.audioCacheUsed,
                    value = AudioFormatters.formatBytes(uiState.audioCacheBytes)
                )
                Spacer(modifier = Modifier.height(6.dp))
                StorageRow(
                    label = strings.pinnedDownloadsUsed,
                    value = AudioFormatters.formatBytes(uiState.pinnedBytes)
                )
                Spacer(modifier = Modifier.height(14.dp))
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
                Spacer(modifier = Modifier.height(8.dp))
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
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

        // Statistics shortcut
        item(key = "settings_stats") {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .clickable { viewModel.openRoute(DetailRoute.Stats) },
                shape = RoundedCornerShape(16.dp),
                color = colorScheme.surfaceContainer
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 60.dp)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.BarChart,
                        contentDescription = null,
                        tint = colorScheme.primary,
                        modifier = Modifier.size(24.dp)
                    )
                    Spacer(modifier = Modifier.width(14.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.sectionStats,
                            style = MaterialTheme.typography.titleMedium,
                            color = colorScheme.onSurface
                        )
                        Text(
                            text = strings.viewStats,
                            style = MaterialTheme.typography.bodySmall,
                            color = colorScheme.onSurfaceVariant
                        )
                    }
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colorScheme.onSurfaceVariant
                    )
                }
            }
        }

        // Active Sessions
        item(key = "settings_sessions") {
            SettingsCard(title = strings.sectionSessions) {
                when {
                    uiState.isLoadingSessions && uiState.sessions.isEmpty() -> {
                        CircularProgressIndicator(
                            modifier = Modifier
                                .size(24.dp)
                                .padding(vertical = 4.dp),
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
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
                                        modifier = Modifier.size(22.dp)
                                    )
                                    Spacer(modifier = Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                                        ) {
                                            Text(
                                                text = device.deviceName.ifBlank { device.platform },
                                                style = MaterialTheme.typography.bodyMedium.copy(
                                                    fontWeight = FontWeight.Medium
                                                ),
                                                color = colorScheme.onSurface,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false)
                                            )
                                            if (device.isCurrent) {
                                                BadgeChip(
                                                    text = strings.currentDevice,
                                                    backgroundColor = extendedColors.offlineBadgeBg,
                                                    contentColor = extendedColors.offlineBadgeContent
                                                )
                                            }
                                        }
                                        Text(
                                            text = device.platform,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colorScheme.onSurfaceVariant
                                        )
                                    }
                                    if (!device.isCurrent) {
                                        TextButton(
                                            onClick = { sessionPendingRevoke = device },
                                            modifier = Modifier.heightIn(min = 48.dp)
                                        ) {
                                            Text(
                                                text = strings.revoke,
                                                color = colorScheme.error
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Sign Out & Version
        item(key = "settings_sign_out") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Button(
                    onClick = { showSignOutDialog = true },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colorScheme.errorContainer,
                        contentColor = colorScheme.onErrorContainer
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Logout,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = strings.signOut)
                }

                Text(
                    text = "${strings.appVersion}: ${uiState.appVersion}",
                    style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                    color = colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.height(8.dp))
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
private fun SettingsCard(
    title: String,
    content: @Composable () -> Unit
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainer
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.primary
            )
            Spacer(modifier = Modifier.height(12.dp))
            content()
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
            color = MaterialTheme.colorScheme.onSurface
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium.merge(TabularTextStyle).copy(
                fontWeight = FontWeight.Medium
            ),
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
