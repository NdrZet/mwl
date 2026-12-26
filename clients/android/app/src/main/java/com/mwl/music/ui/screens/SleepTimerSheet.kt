package com.mwl.music.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bedtime
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mwl.music.player.SleepTimerMode
import com.mwl.music.ui.components.BadgeChip
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.i18n.MwlStrings
import com.mwl.music.ui.theme.TabularTextStyle
import java.util.Locale

internal fun formatSleepCountdown(remainingMs: Long): String {
    val totalSeconds = (remainingMs.coerceAtLeast(0L) + 999L) / 1000L
    val hours = totalSeconds / 3600L
    val minutes = (totalSeconds % 3600L) / 60L
    val seconds = totalSeconds % 60L
    return if (hours > 0L) {
        String.format(Locale.US, "%d:%02d:%02d", hours, minutes, seconds)
    } else {
        String.format(Locale.US, "%d:%02d", minutes, seconds)
    }
}

private fun sleepTimerLabel(mode: SleepTimerMode, strings: MwlStrings): String = when (mode) {
    SleepTimerMode.OFF -> strings.sleepTimerOff
    SleepTimerMode.MIN_15 -> strings.sleepTimer15m
    SleepTimerMode.MIN_30 -> strings.sleepTimer30m
    SleepTimerMode.MIN_45 -> strings.sleepTimer45m
    SleepTimerMode.MIN_60 -> strings.sleepTimer60m
    SleepTimerMode.END_OF_TRACK -> strings.sleepTimerEndOfTrack
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SleepTimerSheet(
    currentMode: SleepTimerMode,
    remainingMs: Long?,
    onDismiss: () -> Unit,
    onSelectMode: (SleepTimerMode) -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val isActive = currentMode != SleepTimerMode.OFF

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colorScheme.surfaceContainerHigh,
        contentColor = colorScheme.onSurface
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(bottom = 12.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Rounded.Bedtime,
                        contentDescription = null,
                        tint = if (isActive) colorScheme.primary else colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(22.dp)
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Text(
                        text = strings.sleepTimer,
                        style = MaterialTheme.typography.titleLarge,
                        color = colorScheme.onSurface
                    )
                }

                if (isActive) {
                    val activeLabel = when {
                        currentMode == SleepTimerMode.END_OF_TRACK -> strings.sleepTimerEndOfTrack
                        remainingMs != null && remainingMs > 0L -> formatSleepCountdown(remainingMs)
                        else -> strings.sleepTimerActive
                    }
                    BadgeChip(
                        text = activeLabel,
                        backgroundColor = colorScheme.primaryContainer,
                        contentColor = colorScheme.onPrimaryContainer
                    )
                }
            }

            HorizontalDivider(color = colorScheme.outlineVariant)
            Spacer(modifier = Modifier.height(4.dp))

            Column(modifier = Modifier.selectableGroup()) {
                SleepTimerMode.entries.forEach { mode ->
                    val selected = mode == currentMode
                    val showCountdown = selected && mode != SleepTimerMode.OFF &&
                        mode != SleepTimerMode.END_OF_TRACK &&
                        remainingMs != null && remainingMs > 0L

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .selectable(
                                selected = selected,
                                role = Role.RadioButton,
                                onClick = {
                                    onSelectMode(mode)
                                    onDismiss()
                                }
                            )
                            .padding(horizontal = 20.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        RadioButton(
                            selected = selected,
                            onClick = null
                        )
                        Spacer(modifier = Modifier.width(14.dp))
                        Text(
                            text = sleepTimerLabel(mode, strings),
                            style = MaterialTheme.typography.bodyLarge.copy(
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                            ),
                            color = if (selected) colorScheme.primary else colorScheme.onSurface,
                            modifier = Modifier.weight(1f)
                        )
                        if (showCountdown) {
                            remainingMs?.let { ms ->
                                Text(
                                    text = formatSleepCountdown(ms),
                                    style = MaterialTheme.typography.labelLarge.merge(TabularTextStyle),
                                    color = colorScheme.primary
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
