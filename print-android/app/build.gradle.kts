plugins {
    id("com.android.application")
}

repositories {
    google()
    mavenCentral()
}

android {
    namespace = "br.com.koma.print.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "br.com.koma.print.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 7
        versionName = "1.4.2"
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(project(":"))
}
