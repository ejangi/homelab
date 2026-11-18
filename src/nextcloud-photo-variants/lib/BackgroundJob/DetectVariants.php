<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\BackgroundJob;
use OCA\PhotoVariants\Service\VariantDetector;
use OCA\PhotoVariants\Service\MobileScope;
use OCP\BackgroundJob\TimedJob;
use OCP\AppFramework\Utility\ITimeFactory;
class DetectVariants extends TimedJob {
    public function __construct(ITimeFactory $time,private VariantDetector $detector,private MobileScope $scope) {
        parent::__construct($time);$this->setInterval(60);$this->setTimeSensitivity(self::TIME_INSENSITIVE);
    }
    protected function run($argument): void {
        foreach(array_keys($this->scope->all()) as $user) { $this->detector->run($user,5); }
    }
}
