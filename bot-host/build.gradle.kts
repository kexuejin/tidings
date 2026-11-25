// SPDX-License-Identifier: GPL-3.0-only

// Tenon bot-host: pure IM Bot runtime, per-bot token registry, host sovereignty grants,
// dual inbound delivery (long-poll / webhook), outbound frame-budget & A2UI validation,
// and standard MCP server hosting / 0600 mcpServers config injection.
//
// Zero agent/model/prompt/driver/worktree domain concepts: any bot (weather, RSS, or team)
// runs on the exact same host contract.
plugins {
    alias(libs.plugins.kotlinJvm)
    alias(libs.plugins.kotlinSerialization)
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    api(project(":core"))
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.serialization.json)
    testImplementation(libs.kotlin.test)
    testImplementation(libs.kotlinx.coroutines.test)
}
